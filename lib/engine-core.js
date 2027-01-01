// engine.js — 磁盘分析引擎（原生 fs 遍历）
// 双形态：
//   1) 模块：const { run } = require('./engine.js'); const res = await run(argv);
//   2) 直接执行：node engine.js --roots "C:\;D:\" --suggest [--time]
//      （直接执行时 stdout 输出 '\n' + JSON.stringify(结果)，兼容原 dsk-helper 行为）
// 模式:
//   --roots "C:\;D:\" --exclude "x;y" [--suggest] [--progress <file>] [--report <file>] [--time]
//   --dir <path>                       # 下钻模式
//   --organize --plan <file> --map <file>       # 目录整理
//   --fix-shortcuts <file> [--map <file>]       # 快捷方式修复
//   --restore-shortcuts <file>                 # 快捷方式恢复
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const i18nDetect = require('./i18n.js').detect;
const guard = require('./guard.js');
const limiterLib = require('./limiter.js');
const topn = require('./topn.js');
const ageLib = require('./age.js');

// 规则单源：所有规则表与阈值默认值来自 lib/rules.js（只读常量，多实例共享）
const Rules = require('./rules.js');
const { EXT_CAT } = Rules;

// SIGTERM 是进程级的：无法归属某个实例，所以保留模块级标志，所有实例都看得到。
let sigtermRequested = false;

// ---------- 纯路径工具（模块级：供引擎闭包与单测共用） ----------
function lowPath(s) { return String(s || '').toLowerCase(); }
// UNC 根前缀（\\server\share）：旧实现 splitSegs 会把 server/share 当成普通段、
// rootPathOf 又丢掉 \\ 前缀，导致 UNC 扫描根下垃圾根路径被拼成相对路径（P3-2，R7 v0.30.0）。
function uncPrefix(p) {
  const m = /^(\\\\[^\\/]+[\\/][^\\/]+)/.exec(String(p || ''));
  return m ? m[1].replace(/\//g, '\\') : '';
}
function splitSegs(p) {
  let s = String(p || '');
  const unc = uncPrefix(s);
  if (unc) s = s.slice(unc.length);
  return lowPath(s).replace(/^[a-z]:[\\/]/, '').replace(/^[a-z]:/, '').split(/[\\/]+/).filter(Boolean);
}
// 把命中规则的目录段前缀还原成绝对路径（保留原始大小写；segs 段数不含盘符）。
// UNC：parts 前两段是 server/share，偏移 2 并补回 \\ 前缀（否则丢共享前缀 → 相对路径）。
function rootPathOf(dir, k) {
  const raw = String(dir || '');
  const unc = uncPrefix(raw);
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (unc) return '\\\\' + parts.slice(0, 2 + k).join('\\');
  return parts.slice(0, 1 + k).join('\\');
}

// ---------- 实例化 ----------
// 每次 run 一个独立实例：可变状态都是本函数的局部变量，内部函数通过闭包共享。
// 旧实现把状态挂在模块顶层，靠 runSerialized 串行；并发 run 会互相覆盖，
// 且 resetState 漏掉了一部分字段（args/roots/阈值等由 main 设置）。
function createEngine(argv) {
  let args = argv || process.argv.slice(2);
  function opt(name, def) {
    const i = args.indexOf(name);
    if (i < 0) return def;
    const v = args[i + 1];
    return v === undefined ? def : v;
  }
  let roots = [];
  let excludes = [];
  let safetyCtx = null;
  let progressFile = '';
  let reportFile = '';
  let cancelFile = '';
  let withTime = false;
  let suggestMode = false;
  let quickMode = false;
  let quickInfo = null;
  let mftPrepassEnabled = true;

  const { DAYS, DUP_FULL_LIMIT, DUP_HEAD, DUP_TAIL, WIDE_MAX_FILES, WIDE_MAX_BYTES, LOOSE_MAX, MAX_DEPTH, CONCURRENCY,
    EXT_JUNK, DIR_CAT_RULES, JUNK_RULES, JUNK_TEMP_LABELS, READONLY_RULES, AUTO_SKIP, USER_ZONE_SEGS, APP_ZONE_SEGS, DRIVE_ROOT_SKIP, CLOUD_SYNC_SEG,
    catOf, dirCat, junkRootFor, readonlyFor, readonlyInfoForPath,
    PROG_NAME_HINTS, PROG_DIR_HINTS, PROG_EXT, ORG_CAT_MAP } = Rules;
  let STALE_MS = Rules.DEFAULTS.STALE_MS;
  let STALE_LARGE_MIN = Rules.DEFAULTS.STALE_LARGE_MIN;
  let DUP_MIN_SIZE = Rules.DEFAULTS.DUP_MIN_SIZE;
  let LOOSE_MS = Rules.DEFAULTS.LOOSE_MS;
  let LOOSE_MIN = Rules.DEFAULTS.LOOSE_MIN;
  let OLD_MS = Rules.DEFAULTS.OLD_MS;
  let OLD_MIN = Rules.DEFAULTS.OLD_MIN;
  // 全局 IO 信号量（评审 P2-6）：本次扫描所有异步 IO（realpath/readdir/stat/哈希/散落目录探测）
  // 共享 CONCURRENCY 个名额；目录遍历用工作队列，不再递归嵌套 pool。
  const ioLimited = limiterLib.create(CONCURRENCY);

function low(s) { return String(s || '').toLowerCase() }
function isDedupZone(p) {
  const segs = splitSegs(p);
  return segs.some(s => USER_ZONE_SEGS.indexOf(s) >= 0);
}
// 扩展查重范围：扫描根浅层（目录深度 ≤2）排除程序/游戏特征与系统段 —— 数据盘无用户区时的 fallback
function wideDedupEligible(segs) {
  if (segs.length > 2) return false;
  for (const s of segs) {
    const n = low(s);
    if (n.charAt(0) === '$' || n === 'system volume information') return false;
    if (PROG_NAME_HINTS.indexOf(n) >= 0) return false;
  }
  return true;
}
function isAppZone(segs) {
  return segs.some(s => APP_ZONE_SEGS.indexOf(s) >= 0);
}
// 扫描自身的进度临时文件（--progress，位于 %TEMP%\dsk-progress-<pid>.json）不得被扫进候选：
// 它在扫描结束时由 CLI 删除，若进入 junk-temp 计划，执行时必然失败并让整次清理报 partial。
function isOwnProgressFile(fp) {
  if (!progressFile) return false;
  return low(path.resolve(fp)) === low(path.resolve(progressFile));
}
function extOf(name) { const i = name.lastIndexOf('.'); if (i <= 0 || i === name.length - 1) return ''; return low(name.slice(i + 1)) }
// A 整改：建议收集阶段的统一否决（受保护/云同步/只在只读清单/扫描根外/扫描排除项）。
// 与 clean 的执行前校验共用 lib/safety.js，避免"建议能清、执行拒绝"或反过来。
function suggestDenied(fullPath, segs, ext, isFile) {
  const safety = require('./safety.js');
  // 性能：安全上下文只建一次（canonRoots 的 realpath 只对根做一次，不再每个文件重算全部根）
  if (!safetyCtx) safetyCtx = safety.makeContext({ roots: roots, excludes: excludes });
  const d = safety.checkPath(fullPath, safetyCtx, isFile);
  if (d.denied) return d;
  // 只读保留对象（AI 模型 / WSL·Docker vhdx / ProgramData 包缓存）一律不进垃圾、陈旧大文件、老旧文件、重复组
  if (isFile !== undefined) {
    const ro = readonlyInfoForPath(fullPath, isFile);
    if (ro) return { denied: true, kind: 'readonly', reason: '只读保留对象（' + ro.label + '）：' + fullPath };
  } else if (readonlyFor(segs, ext)) {
    return { denied: true, kind: 'readonly', reason: '只读保留对象：' + fullPath };
  }
  return { denied: false };
}
// 分类判定（dirCat / catOf）与规则表同在 lib/rules.js —— 同源，且测试可直接回归规则表。
// 这里只保留一个返回 '其他' 兜底的薄封装，供只需"目录分类"的调用点使用。
function classifyDir(segs) { return dirCat(segs) || '其他' }
function junkFor(segs, ext) { for (const r of JUNK_RULES) if (r.match(segs)) return r.label; return EXT_JUNK[ext] || null }

// ---------- 状态（run() 开头 resetState() 重置） ----------
let cancelled = false;
if (!process._dskSigBound) {
  process._dskSigBound = true;
  process.on('SIGTERM', function() { sigtermRequested = true });
}
let visited = new Set();
let dirMap = new Map();
let stats = {
  files: 0, dirs: 0, bytes: 0, emptyDirs: 0, currentPath: '',
  skipped: { permission: 0, cycle: 0, protected: 0, excluded: 0, deep: 0, error: 0, missing: 0 },
  appZoneFiles: 0, appZoneBytes: 0
};
let results = {
  fileCat: {}, fileCatCount: {}, ext: {}, junk: {}, junkCount: {},
  topFiles: [], emptyDirs: [], createdBuckets: {}, modifiedBuckets: {}, ageBuckets: {}
};
// 建议模式数据
let bySize = new Map();      // size -> [{path, size}]（仅用户区且 ≥1MB）
let bySizeWide = new Map();  // size -> [{path, size, wide}] 扩展候选：扫描根浅层非程序目录
let wideCount = 0;           // 扩展候选已收集文件数（封顶防哈希阶段卡顿）
let userZoneSeen = false;    // 本次扫描是否见过用户区目录（报告 dupScan 用）
let cloudSyncSkipped = 0;    // OneDrive 云占位跳过计数（报告提示用）
let junkPaths = new Map();   // junk label -> Map<rootPath, bytes>（一键清理用的真实根路径 + 各根字节汇总）
let manualPaths = new Map(); // 只读清单 label -> Map<path, bytes>（v0.20：AI 模型 / vhdx / ProgramData；永不进清理）
let staleFiles = [];         // {path, size, mtimeMs} 修改时间超阈值（非游戏库区）
let oldFilesTop = [];        // 老旧文件候选 TopN 最小堆（v0.12 old-files 建议）
let dirOld = new Map();      // dir -> {count, oldCount}（目录内创建时间统计，仅用户区）
let looseCandidates = [];    // {path, name, zone:'drive'|'user'} 散落目录候选（walk 收集）
let looseDirs = [];          // {path, bytes, modified, kind:'loose'|'program', cat} 分析结果
let now = Date.now();
let lastProg = 0;

// 协作式取消：除了 POSIX 的 SIGTERM 标志，还接受一个取消标记文件。
// Windows 上 child.kill() 是 TerminateProcess（不会触发 SIGTERM handler），
// 所以 GUI 的取消/进度轮询必须靠标记文件才能拿到 partial 报告而不是硬杀。
function cancelRequested() {
  if (cancelled || sigtermRequested) return true;
  if (!cancelFile) return false;
  try { return fs.existsSync(cancelFile); } catch (e) { return false; }
}

// 跳过原因必须如实：ENOENT 是“路径不存在”（用户拼错/盘符失效），不是权限问题。
// 旧实现把两者都记成 permission，报告里看不出真正原因。
function countSkip(e, fallback) {
  const code = e && e.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') stats.skipped.missing++;
  else stats.skipped[fallback]++;
}

function resetState() {
  cancelled = false;
  STALE_MS = Rules.DEFAULTS.STALE_MS;
  STALE_LARGE_MIN = Rules.DEFAULTS.STALE_LARGE_MIN;
  DUP_MIN_SIZE = Rules.DEFAULTS.DUP_MIN_SIZE;
  LOOSE_MS = Rules.DEFAULTS.LOOSE_MS;
  LOOSE_MIN = Rules.DEFAULTS.LOOSE_MIN;
  visited = new Set();
  dirMap = new Map();
  stats = {
    files: 0, dirs: 0, bytes: 0, emptyDirs: 0, currentPath: '',
    skipped: { permission: 0, cycle: 0, protected: 0, excluded: 0, deep: 0, error: 0, junction: 0, missing: 0 },
    appZoneFiles: 0, appZoneBytes: 0
  };
  results = {
    fileCat: {}, fileCatCount: {}, ext: {}, junk: {}, junkCount: {},
    topFiles: [], emptyDirs: [], createdBuckets: {}, modifiedBuckets: {}, ageBuckets: {}
  };
  bySize = new Map();
  bySizeWide = new Map();
  wideCount = 0;
  userZoneSeen = false;
  cloudSyncSkipped = 0;
  junkPaths = new Map();
  manualPaths = new Map();
  staleFiles = [];
  oldFilesTop = [];
  dirOld = new Map();
  looseCandidates = [];
  looseDirs = [];
  now = Date.now();
  lastProg = 0;
}

function writeProgress() {
  if (!progressFile) return;
  try {
    fs.writeFileSync(progressFile, JSON.stringify({
      phase: 'walk',
      files: stats.files, dirs: stats.dirs, bytes: stats.bytes,
      emptyDirs: stats.emptyDirs, currentPath: stats.currentPath,
      skipped: stats.skipped
    }), 'utf8');
  } catch (e) { /* 忽略 */ }
}

// MFT 预扫是否可以尝试。任一条不满足就跳过（并给出可解释的原因）。
// 单独抽出来是为了让"为什么没跑 MFT"能被测试断言，而不是散在 if 里。
// 默认化（v0.9.x）：单盘符根扫描默认先做 MFT 概览，不再要求 --suggest；
// 可分别用 --no-mft / config scan.mftPrepass=false / MCP mft:false / GUI 开关关闭。
function shouldTryMft() {
  if (args.indexOf('--no-mft') >= 0) return false;
  if (!mftPrepassEnabled) return false;
  if (process.platform !== 'win32') return false;
  if (roots.length !== 1) return false;
  if (!/^[a-zA-Z]:[\\/]?$/.test(roots[0] || '')) return false;
  return true;
}

// 给出"为什么没跑 MFT"，用于报告字段与测试断言。
function mftSkipReason() {
  if (args.indexOf('--no-mft') >= 0) return '已用 --no-mft 显式关闭 MFT 预扫';
  if (!mftPrepassEnabled) return '配置已关闭 MFT 预扫（scan.mftPrepass=false）';
  if (process.platform !== 'win32') return 'MFT 仅在 Windows 上可用';
  if (roots.length !== 1) return '扫描根不是单个盘（MFT 只能覆盖一个卷，多根会以偏概全）';
  if (!/^[a-zA-Z]:[\\/]?$/.test(roots[0] || '')) return '扫描根不是盘符根目录';
  return 'MFT 不可用';
}

// 把阶段信息写进进度文件：CLI 状态行与 GUI 轮询读同一个文件。
// phase: 'mft' 表示"概览已就绪、遍历仍在进行"；'done' 由既有逻辑在结束时写。
function writeProgressPhase(phase, extra) {
  if (!progressFile) return;
  try {
    const base = {
      phase: phase,
      files: extra && extra.summary ? extra.summary.totalFiles : 0,
      dirs: extra && extra.summary ? extra.summary.totalDirs : 0,
      bytes: extra && extra.summary ? extra.summary.totalBytes : 0,
      emptyDirs: 0,
      currentPath: 'MFT 概览已就绪，正在遍历补全建议…',
      skipped: stats.skipped || {}
    };
    if (extra) base.mftOverview = extra;
    fs.writeFileSync(progressFile, JSON.stringify(base), 'utf8');
  } catch (e) { /* 忽略 */ }
}

// 原子写（评审 B3）：先写同目录临时文件，再 rename 覆盖。
// 直接 writeFileSync 在中途被杀会留下半截 JSON，而读取端一律把解析失败 catch 成
// "空数组"——于是回滚记录静默消失，已经移动过的文件再也回不来。
// 同目录 rename 在 NTFS 上是原子替换，读端要么看到旧的完整内容，要么看到新的完整内容。
function writeFileAtomic(target, data) {
  const tmp = target + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
    throw e;
  }
}

// ---------- 目录遍历（全局工作队列 + IO 信号量，评审 P2-6） ----------
// 旧实现：walk() 在每个目录里 await pool(childDirs, walk)，每层目录各开一组 worker，
// 递归树越深在途 IO 理论上按深度相乘。现在改为单一目录工作队列：CONCURRENCY 个
// worker 从队列取目录，目录任务本身不占 IO 名额；真正的 realpath/readdir/stat 才通过
// 全局信号量 ioLimited 占名额，因此全树在途 IO 恒定 ≤ CONCURRENCY，且无死锁
// （持有名额的 fn 内不再等待名额）。子树聚合在遍历完成后按深度倒序回填，与旧递归等价。
async function walk(rootDir, rootSegs, rootDepth, rootAppZone) {
  const queue = [];
  const waiters = [];
  const nodes = [];
  let pending = 0;
  function pushTask(task) {
    pending++;
    queue.push(task);
    if (waiters.length) waiters.shift()();
  }
  function taskDone() {
    pending--;
    if (pending === 0 && waiters.length) {
      const ws = waiters.splice(0);
      for (const w of ws) w();
    }
  }
  async function takeTask() {
    for (;;) {
      if (queue.length) return queue.shift();
      if (pending === 0) return null;
      await new Promise(function (resolve) { waiters.push(resolve); });
    }
  }

  async function processDir(task) {
    const dir = task.dir;
    const segs = task.segs;
    // 取消不是异常：在目录边界返回 null，让 main 产出 status=cancelled 的部分报告。
    if (cancelRequested()) { cancelled = true; return null; }
    // v0.15 性能：不再每目录调一次 fsp.realpath。junction/symlink 已在文件名循环里按
    // dirent.isSymbolicLink() 跳过（不进入 childDirs），普通目录不会形成环或别名；
    // 用归一化字符串路径做 visited 键即可（多根/重复入队仍能去重）。
    const key = low(dir).replace(/[\\/]+$/, '');
    if (visited.has(key)) { stats.skipped.cycle++; return null; }
    if (task.depth > MAX_DEPTH) { stats.skipped.deep++; return null; }
    const lp = low(dir);
    for (const ex of excludes) { if (lp === ex || lp.indexOf(ex + '\\') === 0) { stats.skipped.excluded++; return null; } }
    for (const s of AUTO_SKIP) { if (segs.indexOf(s) >= 0) { stats.skipped.protected++; return null; } }
    visited.add(key);
    const appZone = task.inAppZone || isAppZone(segs);
    // 目录整理建议：盘根 / 用户区根部的第一层目录为「散落候选」（仅建议模式收集）
    const thisRoot = low(dir).replace(/[\\/]+$/, '');
    const isDriveRoot = /^[a-z]:$/.test(thisRoot);
    const isUserZoneRoot = !isDriveRoot && segs.indexOf('users') >= 0 && USER_ZONE_SEGS.indexOf(segs[segs.length - 1]) >= 0;
    let entries;
    try { entries = await ioLimited(function () { return fsp.readdir(dir, { withFileTypes: true }); }); }
    catch (e) { countSkip(e, 'permission'); return null; }
    if (entries.length === 0) {
      stats.emptyDirs++;
      // A 整改：受保护/云同步/只读保留/根外的空目录不进清理样本（清理侧仍会再校验一遍）
      const ed = suggestDenied(dir, segs, '', false);
      if (!ed.denied && results.emptyDirs.length < 2000) results.emptyDirs.push(dir);
    }
    const childDirs = [];
    const fileEntries = [];
    for (const en of entries) {
      // 不跟随联接点/符号链接（v0.7.3）：避免 junction 抢占 visited，把真实用户目录判成 cycle。
      if (en.isSymbolicLink()) { stats.skipped.junction++; continue; }
      if (isOwnProgressFile(path.join(dir, en.name))) continue;
      if (en.isDirectory()) childDirs.push(en);
      else if (en.isFile()) fileEntries.push(en);
    }
    if (suggestMode && (isDriveRoot || isUserZoneRoot) && !guard.isCloudSyncPath(dir)) {
      for (const en of childDirs) {
        const n = low(en.name);
        if (n.charAt(0) === '$') continue;
        if (isDriveRoot && DRIVE_ROOT_SKIP.indexOf(n) >= 0) continue;
        const full = path.join(dir, en.name);
        // OneDrive 与受保护目录绝不能成为整理候选（移动会同步影响云端/系统）
        if (!guard.checkDestructivePath(full).ok) continue;
        looseCandidates.push({ path: full, name: en.name, zone: isDriveRoot ? 'drive' : 'user' });
      }
    }
    const agg = { bytes: 0, files: 0, dirs: childDirs.length };
    const handleFile = async function (en) {
      if (cancelled) return;
      let st;
      try { st = await fsp.stat(path.join(dir, en.name)); } catch (e) { return; }
      const sz = st.size;
      agg.bytes += sz; agg.files++;
      stats.files++; stats.bytes += sz;
      const ext = extOf(en.name);
      const cat = catOf(ext, segs);
      results.fileCat[cat] = (results.fileCat[cat] || 0) + sz;
      results.fileCatCount[cat] = (results.fileCatCount[cat] || 0) + 1;
      const ek = ext === '' ? '(无扩展名)' : ext;
      results.ext[ek] = (results.ext[ek] || 0) + sz;
      // T6：未分类的部分按扩展名累计，报告再据此输出"未分类 Top"。
      // 缺口必须能被看见，否则"其他 XX%"永远是个没人能处理的数字。
      if (cat === '其他') {
        if (!results.uncatExt) results.uncatExt = {};
        if (!results.uncatExtCount) results.uncatExtCount = {};
        results.uncatExt[ek] = (results.uncatExt[ek] || 0) + sz;
        results.uncatExtCount[ek] = (results.uncatExtCount[ek] || 0) + 1;
      }
      if (appZone) { stats.appZoneFiles++; stats.appZoneBytes += sz; }
      const jl = junkFor(segs, ext);
      if (jl) {
        results.junk[jl] = (results.junk[jl] || 0) + sz; results.junkCount[jl] = (results.junkCount[jl] || 0) + 1;
        if (suggestMode) {
          // 记录真实路径样本：目录型垃圾记**根目录**（v0.12 起，最浅命中前缀），
          // 文件型垃圾（.dmp/.tmp）记文件本身。
          // v0.16（P1-6）：按根累计字节，报告 junk-temp.pathItems 与 clean.validate 的 estBytes 同源。
          let pmap = junkPaths.get(jl);
          if (!pmap) { pmap = new Map(); junkPaths.set(jl, pmap); }
          let jp;
          if (EXT_JUNK[ext]) jp = path.join(dir, en.name);
          else {
            const jr = junkRootFor(segs);
            jp = jr ? rootPathOf(dir, jr.segs.length) : dir;
          }
          if (pmap.has(jp)) pmap.set(jp, pmap.get(jp) + (sz || 0));
          else if (pmap.size < 5000) pmap.set(jp, sz || 0);
        }
      }
      // v0.20：只读清单（AI 模型缓存 / WSL·Docker vhdx / ProgramData 更新包）——只统计与列路径，
      // 永不进入 junk-temp/clean 任何类型（规则单源见 rules.js READONLY_RULES）。
      if (suggestMode) {
        const ro = readonlyFor(segs, ext);
        if (ro) {
          let rmap = manualPaths.get(ro.label);
          if (!rmap) { rmap = new Map(); manualPaths.set(ro.label, rmap); }
          const rp = ro.fileLevel ? path.join(dir, en.name) : rootPathOf(dir, ro.prefixLen);
          if (rmap.has(rp)) rmap.set(rp, rmap.get(rp) + (sz || 0));
          else if (rmap.size < 5000) rmap.set(rp, sz || 0);
        }
      }
      // TopN 最小堆（评审 P2-6）：旧实现每次插入都 sort(100)；输出在 finalize 统一排序。
      if (sz > 0) topn.push(results.topFiles, { path: path.join(dir, en.name), bytes: sz }, 100);
      // Always collect time buckets for age distribution (cheap, already have stat)
      if (st.birthtime && !isNaN(st.birthtime.getTime())) { const y = st.birthtime.getFullYear(); results.createdBuckets[y] = (results.createdBuckets[y] || 0) + sz; }
      {
        const y = st.mtime.getFullYear(); results.modifiedBuckets[y] = (results.modifiedBuckets[y] || 0) + sz;
      }
      // v0.12：按修改时间的年龄分桶（报告用；与建议决策无关）
      {
        const bk = ageLib.bucketKey(now - st.mtimeMs);
        const cur = results.ageBuckets[bk] || (results.ageBuckets[bk] = { bytes: 0, files: 0 });
        cur.bytes += sz; cur.files++;
      }
      if (suggestMode && !appZone) {
        const isCloudSync = guard.isCloudSyncPath(dir);
        if (isCloudSync) { cloudSyncSkipped++; }
        // 去重候选：① 用户区 ≥1MB（原有）；② 扫描根浅层（深度≤2）非程序目录 —— 数据盘无用户区时的 fallback
        // OneDrive 云占位排除：哈希会触发静默下载，整体不参与查重
        let dz = null;
        const fullFile = path.join(dir, en.name);
        // A 整改：只读保留对象 / 受保护 / 云同步 / 扫描范围外 / 排除项不进查重、陈旧大文件、老旧文件候选
        const fileDenied = suggestDenied(fullFile, segs, ext, true).denied;
        if (sz >= DUP_MIN_SIZE && !isCloudSync && !fileDenied) {
          if (isDedupZone(dir)) {
            dz = bySize; userZoneSeen = true;
          } else if (wideCount < WIDE_MAX_FILES && sz <= WIDE_MAX_BYTES && wideDedupEligible(segs)) {
            dz = bySizeWide; wideCount++;
          }
        }
        if (dz) {
          const item = { path: fullFile, size: sz };
          if (dz === bySizeWide) item.wide = true;
          const arr = dz.get(sz);
          if (arr) arr.push(item); else dz.set(sz, [item]);
        }
        // 陈旧大文件建议排除云同步目录（删除会同步影响云端）
        // v0.21 性能：收集即按 STALE_LARGE_MIN 过滤（旧实现把所有超龄文件都放进 staleFiles，
        // 最后 buildSuggestions 才筛大小——盘上几十万老旧小文件会让该数组无界增长）。
        if (!fileDenied && now - st.mtimeMs > STALE_MS && sz >= STALE_LARGE_MIN && !isCloudSync) staleFiles.push({ path: fullFile, size: sz, modified: st.mtime.toISOString().slice(0, 10) });
        // v0.12：老旧文件候选（用户区、非云同步、≥阈值大小）—— old-files 建议
        if (!fileDenied && isDedupZone(dir) && !isCloudSync && sz >= OLD_MIN && now - st.mtimeMs > OLD_MS) {
          topn.push(oldFilesTop, { path: fullFile, bytes: sz, modified: st.mtime.toISOString().slice(0, 10), ageDays: Math.floor((now - st.mtimeMs) / DAYS) }, 50);
        }
        if (isDedupZone(dir)) {
          const dob = dirOld.get(dir);
          if (dob) {
            dob.count++;
            if (st.birthtime && !isNaN(st.birthtime.getTime()) && now - st.birthtimeMs > STALE_MS) dob.oldCount++;
          } else {
            dirOld.set(dir, { count: 1, oldCount: (st.birthtime && !isNaN(st.birthtime.getTime()) && now - st.birthtimeMs > STALE_MS) ? 1 : 0 });
          }
        }
      }
    };
    if (fileEntries.length > 0) {
      // 文件 stat 按批进入全局信号量：每批最多 CONCURRENCY 个；多个目录 worker
      // 同时提交时由 ioLimited 保证全局在途总数仍 ≤ CONCURRENCY。
      for (let i = 0; i < fileEntries.length; i += CONCURRENCY) {
        const batch = fileEntries.slice(i, i + CONCURRENCY);
        await Promise.all(batch.map(function (en) {
          return ioLimited(function () { return handleFile(en); }).catch(function (e) {
            if (e && e.message === 'CANCELLED') throw e;
            stats.skipped.error++;
          });
        }));
      }
    }
    const node = {
      lp: lp, path: dir, bytes: agg.bytes, files: agg.files, dirs: agg.dirs,
      cat: classifyDir(segs), depth: task.depth, parent: task.parent, children: [],
    };
    nodes.push(node);
    if (task.parent) task.parent.children.push(node);
    for (const en of childDirs) {
      pushTask({
        dir: path.join(dir, en.name),
        segs: segs.concat(splitSegs(en.name)).filter(Boolean),
        depth: task.depth + 1,
        inAppZone: appZone,
        parent: node,
      });
    }
    stats.dirs++;
    if (Date.now() - lastProg > 250) { lastProg = Date.now(); stats.currentPath = dir; writeProgress(); }
    task.node = node;
    return node;
  }

  async function dirWorker() {
    for (;;) {
      const task = await takeTask();
      if (!task) return;
      try { await processDir(task); }
      catch (e) {
        if (e && e.message === 'CANCELLED') cancelled = true;
        else stats.skipped.error++;
      } finally { taskDone(); }
    }
  }

  const rootTask = { dir: rootDir, segs: rootSegs, depth: rootDepth, inAppZone: rootAppZone, parent: null };
  pushTask(rootTask);
  const workers = [];
  for (let w = 0; w < CONCURRENCY; w++) workers.push(dirWorker());
  await Promise.all(workers);
  // 回填子树聚合：子节点深度恒比父节点大 1，按深度倒序即可保证先子后父。
  nodes.sort(function (a, b) { return b.depth - a.depth; });
  for (const nd of nodes) {
    if (nd.parent) {
      nd.parent.bytes += nd.bytes;
      nd.parent.files += nd.files;
      nd.parent.dirs += nd.dirs;
    }
  }
  for (const nd of nodes) {
    dirMap.set(nd.lp, { path: nd.path, bytes: nd.bytes, files: nd.files, dirs: nd.dirs, cat: nd.cat });
  }
  return rootTask.node || null;
}

async function pool(items, fn) {
  let i = 0;
  const workers = [];
  const limit = Math.min(CONCURRENCY, items.length);
  for (let w = 0; w < limit; w++) {
    workers.push((async function() {
      while (i < items.length) {
        const item = items[i++];
        try { await ioLimited(function () { return fn(item); }); }
        catch (e) { if (e && e.message === 'CANCELLED') throw e; stats.skipped.error++; }
      }
    })());
  }
  await Promise.all(workers);
}

function finalize() {
  const extArr = Object.keys(results.ext).map(k => ({ ext: k, bytes: results.ext[k] }));
  extArr.sort((a, b) => b.bytes - a.bytes);
  const extTop = extArr.slice(0, 30);
  const rest = extArr.slice(30).reduce((a, x) => a + x.bytes, 0);
  if (rest > 0) extTop.push({ ext: '(其他)', bytes: rest });
  const category = Object.keys(results.fileCat).map(k => ({ label: k, bytes: results.fileCat[k], count: results.fileCatCount[k] || 0 }));
  // T6（v9-2）：未分类部分按扩展名排出来。
  // 没有这一段，规则缺口只会表现为一个"其他 XX%"的大数字，没人知道该补什么；
  // 有了它，缺口自己暴露（例如"pak 296.88 GB 未分类"直接指向要补的规则）。
  const UNCAT_TOP_N = 20;
  const uncategorizedTop = Object.keys(results.uncatExt || {})
    .map(k => ({
      ext: k,
      bytes: results.uncatExt[k],
      count: (results.uncatExtCount && results.uncatExtCount[k]) || 0,
      share: stats.bytes > 0 ? Number(((results.uncatExt[k] / stats.bytes) * 100).toFixed(2)) : 0,
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, UNCAT_TOP_N);
  category.sort((a, b) => b.bytes - a.bytes);
  const dirArr = [];
  dirMap.forEach(v => dirArr.push(v));
  dirArr.sort((a, b) => b.bytes - a.bytes);
  const topDirs = dirArr.slice(0, 50).map(d => ({ path: d.path, bytes: d.bytes, files: d.files, dirs: d.dirs, cat: d.cat }));
  const junk = Object.keys(results.junk).map(k => ({ label: k, bytes: results.junk[k], count: results.junkCount[k] || 0 }));
  junk.sort((a, b) => b.bytes - a.bytes);
  const timeBuckets = {
    created: results.createdBuckets, modified: results.modifiedBuckets
  };
  const ageBuckets = ageLib.BUCKET_KEYS.map(function (k) {
    const v = results.ageBuckets[k] || { bytes: 0, files: 0 };
    return { bucket: k, bytes: v.bytes || 0, files: v.files || 0 };
  });
  // TopN 用最小堆维护（见 lib/topn.js），输出前统一降序排序一次（旧实现每次插入都维持降序）。
  topn.sortDesc(results.topFiles);
  return {
    summary: {
      roots, totalFiles: stats.files, totalDirs: dirMap.size, totalBytes: stats.bytes,
      emptyDirs: stats.emptyDirs, skipped: stats.skipped, scannedAt: new Date().toISOString(),
      status: cancelled ? 'cancelled' : 'done',
      // A 整改：把本次扫描的排除/保留前缀写进报告。清理侧据此判定“祖先目录是否包住保留项”；
      // 旧报告缺少该字段时不允许整目录处理。
      excludes: excludes.slice(),
      safety: { version: 1, excludesRecorded: true },
      appZoneFiles: stats.appZoneFiles, appZoneBytes: stats.appZoneBytes,
      dupScan: suggestMode ? { userZoneSeen: userZoneSeen, wideCandidates: wideCount, cloudSyncSkipped: cloudSyncSkipped } : undefined
    },
    category, extTop, topDirs, topFiles: results.topFiles, junk,
    emptyDirSample: results.emptyDirs, timeBuckets, ageBuckets, uncategorizedTop
  };
}

// ---------- 建议引擎（--suggest） ----------
// E: 两阶段哈希 —— 阶段1 只读 head；head 命中（同尺寸组≥2）才读 tail；tail 命中且 ≤32MB 才全哈希。
async function hashRange(p, start, len) {
  const fh = await fsp.open(p, 'r');
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    return crypto.createHash('sha256').update(bytesRead === len ? buf : buf.slice(0, bytesRead)).digest('hex');
  } finally { await fh.close().catch(function(){}); }
}

async function headHash(p, size) {
  return hashRange(p, 0, Math.min(DUP_HEAD, size));
}

async function tailHash(p, size) {
  return hashRange(p, Math.max(0, size - DUP_TAIL), Math.min(DUP_TAIL, size));
}

async function fullHash(p) {
  const h = crypto.createHash('sha256');
  const fh = await fsp.open(p, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let pos = 0;
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      h.update(bytesRead === buf.length ? buf : buf.slice(0, bytesRead));
      pos += bytesRead;
    }
    return h.digest('hex');
  } finally { await fh.close().catch(function(){}); }
}

// B: 并发分组哈希。items: [{f, size}]，step: 'head'|'tail'|'full'。
// 返回 Map<key, files[]>，仅保留组内 ≥2 的组。
async function hashGroup(items, step) {
  const map = new Map();
  await pool(items, async function(t) {
    let h;
    try {
      if (step === 'head') h = await headHash(t.f.path, t.size);
      else if (step === 'tail') h = await tailHash(t.f.path, t.size);
      else h = await fullHash(t.f.path);
    } catch (e) { return; }
    const key = t.size + '|' + h;
    const arr = map.get(key);
    if (arr) arr.push(t.f); else map.set(key, [t.f]);
  });
  const out = [];
  for (const files of map.values()) if (files.length >= 2) out.push(files);
  return out;
}

// A 整改：垃圾候选生成必须满足「保留项与覆盖它的祖先都不交给执行器」。
// 对一个垃圾根：
//   · 根本身被否决（受保护/云同步/排除/只读）→ 整个跳过（不尝试展开受保护目录内部）；
//   · 根目录整棵子树可证明安全（无否决项/符号链接/读失败）→ 整根作为一个候选；
//   · 根目录包含保留/排除/只读项或联接点/读失败 → 不整收根，递归展开为安全的叶子候选
//     （文件用实际字节，安全子目录整收），保留项本身被跳过；无法证明的部分不列入并置 incomplete。
const MAX_SUGGEST_CANDIDATES = 5000;
function collectTempCandidates() {
  const safety = require('./safety.js');
  const ctx = safety.makeContext({ roots: roots, excludes: excludes });
  const candidates = [];
  const byKey = new Map(); // key -> { path, bytes, key, kind }
  let truncated = false;
  let incomplete = false;
  const safetySkipped = [];
  function keyOf(p) { return low(guard.normalizeLexical(p)).replace(/[\\/]+$/, ''); }
  function addCandidate(p, bytes, kind) {
    const k = keyOf(p);
    if (!k) return;
    if (byKey.has(k)) return;
    // 已有祖先目录候选（整收）则不重复收子项；新加入的目录候选覆盖已收子项
    for (const ex of byKey.values()) {
      if (ex.kind === 'dir' && safety.sameOrUnder(k, ex.key)) return;
    }
    if (kind === 'dir') {
      for (const [k2, ex] of Array.from(byKey.entries())) {
        if (safety.sameOrUnder(k2, k)) byKey.delete(k2);
      }
    }
    if (candidates.length >= MAX_SUGGEST_CANDIDATES) { truncated = true; return; }
    const item = { path: p, bytes: Number(bytes) || 0, key: k, kind: kind };
    byKey.set(k, item);
    candidates.push(item);
  }
  function expandSafe(dir) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e) { incomplete = true; safetySkipped.push({ path: dir, reason: '无法读取目录' }); return; }
    for (const en of ents) {
      const fp = path.join(dir, en.name);
      if (isOwnProgressFile(fp)) continue;
      if (en.isSymbolicLink()) { incomplete = true; safetySkipped.push({ path: fp, reason: '符号链接/联接点未展开' }); continue; }
      let st;
      try { st = fs.lstatSync(fp); }
      catch (e) { incomplete = true; safetySkipped.push({ path: fp, reason: '状态不可读' }); continue; }
      if (st.isSymbolicLink()) { incomplete = true; safetySkipped.push({ path: fp, reason: '符号链接/联接点未展开' }); continue; }
      const isDir = st.isDirectory();
      const isFile = st.isFile();
      if (!isDir && !isFile) { incomplete = true; safetySkipped.push({ path: fp, reason: '非常规对象' }); continue; }
      const denied = safety.checkPath(fp, ctx, isFile);
      if (denied.denied) { safetySkipped.push({ path: fp, reason: denied.reason }); continue; }
      if (isFile) addCandidate(fp, st.size || 0, 'file');
      else {
        const sub = safety.inspectDirectory(fp, ctx);
        if (sub.safe) addCandidate(fp, sub.bytes, 'dir');
        else expandSafe(fp);
      }
    }
  }
  function visitRoot(p, recordedBytes) {
    const rootCheck = safety.checkPath(p, ctx);
    if (rootCheck.denied) { safetySkipped.push({ path: p, reason: rootCheck.reason }); return; }
    let st;
    try { st = fs.lstatSync(p); }
    catch (e) { incomplete = true; safetySkipped.push({ path: p, reason: '无法读取状态' }); return; }
    if (st.isSymbolicLink()) { incomplete = true; safetySkipped.push({ path: p, reason: '符号链接/联接点' }); return; }
    if (st.isFile()) { addCandidate(p, st.size || recordedBytes || 0, 'file'); return; }
    if (!st.isDirectory()) { incomplete = true; safetySkipped.push({ path: p, reason: '非常规对象' }); return; }
    const info = safety.inspectDirectory(p, ctx);
    if (info.safe) { addCandidate(p, info.bytes, 'dir'); return; }
    // 包含保留/排除/只读/联接项或无法完整证明：不整收根，只收能证明安全的叶子。
    expandSafe(p);
  }
  for (const lb of JUNK_TEMP_LABELS) {
    const pm = junkPaths.get(lb);
    if (!pm) continue;
    for (const pair of pm) visitRoot(pair[0], pair[1]);
  }
  return { candidates: candidates, truncated: truncated, incomplete: incomplete, safetySkipped: safetySkipped };
}

async function buildSuggestions(junkArr, emptySample, emptyCount) {
  const s = [];
  // 1) 临时缓存清理（低风险）
  // 可一键清理的垃圾 label 白名单来自规则单源（v0.13 起；新增 JUNK_RULES 不会忘同步）
  const tempLabels = JUNK_TEMP_LABELS;
  const tempItems = [];
  for (const j of junkArr) {
    if (tempLabels.indexOf(j.label) >= 0) tempItems.push({ label: j.label, bytes: j.bytes, count: j.count });
  }
  const tempCand = collectTempCandidates();
  const candidates = tempCand.candidates;
  const tempBytes = candidates.reduce(function (a, c) { return a + (c.bytes || 0); }, 0);
  if (tempBytes > 0) {
    const keptPaths = candidates.map(function (c) { return c.path; }).slice(0, MAX_SUGGEST_CANDIDATES);
    const pathItems = candidates.slice(0, MAX_SUGGEST_CANDIDATES).map(function (c) { return { path: c.path, bytes: c.bytes || 0, kind: c.kind }; });
    s.push({ type: 'junk-temp', title: '清理临时与缓存文件', risk: 'low', estBytes: tempBytes, items: tempItems, paths: keptPaths, pathItems: pathItems,
      pathsTruncated: tempCand.truncated || undefined,
      pathsIncomplete: tempCand.incomplete || undefined,
      safetySkipped: tempCand.safetySkipped.length ? tempCand.safetySkipped.slice(0, 50) : undefined,
      note: '临时文件/浏览器缓存/预读取等，删除后可重新生成' +
        (tempCand.truncated ? '；候选超过 ' + MAX_SUGGEST_CANDIDATES + ' 项，仅列前 ' + MAX_SUGGEST_CANDIDATES + ' 项' : '') });
  }
  // 2) 清空回收站（高-不可逆）
  const rb = junkArr.find(j => j.label === '回收站');
  if (rb && rb.bytes > 0) s.push({ type: 'recycle-bin', title: '清空回收站', risk: 'high-irreversible', estBytes: rb.bytes, items: [{ path: rb.label, bytes: rb.bytes, count: rb.count }], note: '永久删除，不可恢复' });
  // 3) 删除空文件夹（低）
  if (emptyCount > 0) s.push({ type: 'empty-dirs', title: '删除空文件夹', risk: 'low', estBytes: 0, count: emptyCount, items: emptySample.slice(0, 100).map(p => ({ path: p })), note: '共 ' + emptyCount + ' 个空文件夹' });
  // 4) 重复文件（中）—— 两阶段哈希 + 并发（A/B/C/E）；候选 = 用户区 ∪ 扫描根浅层扩展
  const combined = new Map();
  for (const m of [bySize, bySizeWide]) {
    for (const [size, list] of m) {
      const arr = combined.get(size);
      if (arr) arr.push.apply(arr, list); else combined.set(size, list.slice());
    }
  }
  const dupGroups = [];
  const sizeBuckets = [];
  for (const [size, list] of combined) if (list.length >= 2) sizeBuckets.push({ size: size, list: list });
  if (sizeBuckets.length > 0) {
    const headItems = [];
    for (const b of sizeBuckets) for (const f of b.list) headItems.push({ f: f, size: b.size });
    const headGroups = await hashGroup(headItems, 'head');
    // head 命中组：size ≤ 64KB 时 head 已覆盖全文件 → 直接算重复组；否则进入 tail
    // （64KB < size ≤ 128KB 时 head 覆盖 [0,64KB)，tail 覆盖 [size-64KB,size)，二者拼合覆盖全文件）
    const tailItems = [];
    for (const g of headGroups) {
      if (g[0].size <= DUP_HEAD) { dupGroups.push(g); continue; }
      for (const f of g) tailItems.push({ f: f, size: f.size });
    }
    if (tailItems.length > 0) {
      const tailGroups = await hashGroup(tailItems, 'tail');
      // tail 命中组：≤32MB 全哈希确认；>32MB 仅 head+tail 抽样，标 approx 且
      // 绝不进入清理候选（与 dedup.js 的策略一致——近似重复不能当可删除副本）。
      const fullItems = [];
      for (const g of tailGroups) {
        if (g[0].size <= DUP_FULL_LIMIT) { for (const f of g) fullItems.push({ f: f, size: f.size }); }
        else { g.approx = true; dupGroups.push(g); }
      }
      if (fullItems.length > 0) {
        const fullGroups = await hashGroup(fullItems, 'full');
        for (const g of fullGroups) dupGroups.push(g);
      }
    }
  }
  // 仅保留可安全删除的重复：用户区文件，或浅层扩展候选（wide）；保留路径最短者
  const removable = [];
  let dupBytes = 0;
  let approxGroups = 0;
  for (const g of dupGroups) {
    if (g.approx === true) { approxGroups++; continue; } // 仅头尾抽样，不提供删除候选
    const elig = g.filter(f => isDedupZone(f.path) || f.wide);
    if (elig.length < 2) continue;
    elig.sort((a, b) => a.path.length - b.path.length);
    const keep = elig[0];
    const dups = elig.slice(1);
    // 硬链接只能同卷：把跨卷组标出来，GUI/报告才不会把“可硬链接释放”算多。
    const volSet = new Set(elig.map(function (f) {
      const m = /^([a-zA-Z]):/.exec(String(f.path || ''));
      return m ? m[1].toLowerCase() : '';
    }).filter(Boolean));
    const crossVolume = volSet.size > 1;
    dupBytes += dups.reduce((a, f) => a + f.size, 0);
    removable.push({ size: g[0].size, keep: keep.path, removable: dups.map(f => f.path), crossVolume: crossVolume, scope: isDedupZone(keep.path) ? 'user' : 'wide' });
  }
  if (removable.length > 0) s.push({ type: 'duplicates', title: '删除重复文件', risk: 'medium', estBytes: dupBytes, groups: removable.slice(0, 50), approxGroupsOmitted: approxGroups || undefined, note: '保留路径最短者，其余移入回收站（范围：用户区 + 扫描根浅层）' + (approxGroups ? '；另有 ' + approxGroups + ' 个 >32MB 组仅头尾抽样相同，未列为候选（可用 dedup 深度查重）' : '') });
  // 5) 大陈旧文件（中，非游戏库区）
  const staleLarge = staleFiles.filter(f => f.size >= STALE_LARGE_MIN).sort((a, b) => b.size - a.size);
  if (staleLarge.length > 0) s.push({ type: 'stale-large', title: '清理长期未使用的大文件', risk: 'medium', estBytes: staleLarge.reduce((a, f) => a + f.size, 0), itemsTruncated: staleLarge.length > 50 || undefined, items: staleLarge.slice(0, 50).map(f => ({ path: f.path, bytes: f.size, modified: f.modified })), note: '修改时间超过 ' + Math.round(STALE_MS / DAYS) + ' 天且 ≥ ' + fmtBytesMD(STALE_LARGE_MIN) + (staleLarge.length > 50 ? '；仅列前 50 项（共 ' + staleLarge.length + ' 项）' : '') });
  // 5b) 老旧文件（v0.12：用户区，按大小 TopN）
  if (oldFilesTop.length > 0) {
    topn.sortDesc(oldFilesTop);
    s.push({
      type: 'old-files', title: '清理老旧文件（用户区）', risk: 'medium',
      estBytes: oldFilesTop.reduce((a, f) => a + f.bytes, 0),
      itemsTruncated: oldFilesTop.length >= 50 || undefined,
      items: oldFilesTop.slice(0, 50).map(f => ({ path: f.path, bytes: f.bytes, modified: f.modified, ageDays: f.ageDays })),
      note: '修改时间超过 ' + Math.round(OLD_MS / DAYS) + ' 天且 ≥ ' + fmtBytesMD(OLD_MIN) + '（用户区，不含云同步；可用 clean old-files --older-than <时长> 进一步筛选）' + (oldFilesTop.length >= 50 ? '；最多列前 50 项' : '')
    });
  }
  // 6) 卸载残留：v0.18 起移除无条件占位（历史上从未实现检测、每份报告恒多一条空建议）；
  // report.js 的 ACTION_BY_TYPE 仍保留 'uninstall-orphans' 兼容旧报告摘要。
  // 7) 创建时间久远的历史目录（低，仅用户区）
  const oldDirs = [];
  for (const [dir, rec] of dirOld) {
    if (rec.count < 2 || rec.count > 1000) continue;
    if (rec.oldCount === rec.count) {
      const agg = dirMap.get(low(dir));
      if (agg && agg.bytes > 0) oldDirs.push({ path: dir, bytes: agg.bytes, files: rec.count });
    }
  }
  oldDirs.sort((a, b) => b.bytes - a.bytes);
  if (oldDirs.length > 0) s.push({ type: 'created-old', title: '创建时间久远的历史目录', risk: 'low', estBytes: oldDirs.reduce((a, d) => a + d.bytes, 0), items: oldDirs.slice(0, 50).map(d => ({ path: d.path, bytes: d.bytes, files: d.files })), note: '目录内所有文件创建时间超过 ' + Math.round(STALE_MS / DAYS) + ' 天，可能是历史遗留' });
  // 8) 目录整理建议（散落目录：A 类可整理 / B 类仅提示）
  if (looseDirs.length > 0) {
    const loose = looseDirs.filter(d => d.kind === 'loose');
    const prog = looseDirs.filter(d => d.kind === 'program');
    const items = [];
    for (const d of loose.slice(0, 50)) items.push({ path: d.path, bytes: d.bytes, modified: d.modified, kind: 'loose', cat: d.cat, suggestDst: suggestDstOf(d) });
    for (const d of prog.slice(0, 50)) items.push({ path: d.path, bytes: d.bytes, modified: d.modified, kind: 'program', warn: '移动将导致快捷方式失效；如需移动请使用 fixShortcuts 自动重写桌面/开始菜单/任务栏快捷方式' });
    s.push({ type: 'organize-folders', title: '目录整理建议', risk: 'low', estBytes: loose.reduce((a, d) => a + d.bytes, 0), items: items, note: '散落目录检测（修改 >30 天 且 ≥100MB）：loose 类可归入 <盘>:\\整理区\\<分类>\\；program 类为程序/游戏目录仅提示（移动会破坏安装），可配合 fixShortcuts 移动并自动重写快捷方式。可用 disk_organize plan 生成整理计划' });
  }
  // 9) 久未使用的程序（v0.14，只读提示；不参与清理决策，失败不影响扫描）
  try {
    // v0.21：默认走 24h 落盘证据缓存；--refresh 时强制重采（与 MFT 概览刷新同一开关）
    const pu = require('./programs.js').suggestUnusedPrograms({ refresh: args.indexOf('--refresh') >= 0 });
    if (pu) s.push(pu);
  } catch (e) { /* 只读附加信息，失败不影响扫描 */ }
  // 10) 只读手动处理清单（v0.20）：AI 模型缓存 / WSL·Docker vhdx / ProgramData 更新包等。
  // 永不进入任何 clean 类型；只列类别、大小、示例路径与处理建议（规则与 hint 单源在 rules.js）。
  const manualItems = [];
  for (const r of READONLY_RULES) {
    const mm = manualPaths.get(r.label);
    if (!mm || mm.size === 0) continue;
    const pairs = Array.from(mm.entries());
    const bytes = pairs.reduce(function (a, p) { return a + (p[1] || 0); }, 0);
    manualItems.push({
      label: r.label, kind: r.kind, hint: r.hint, bytes: bytes,
      paths: pairs.map(function (p) { return p[0]; }).slice(0, 20), pathCount: pairs.length,
    });
  }
  if (manualItems.length > 0) {
    s.push({
      type: 'manual-cleanup', title: '手动处理清单（只读）', risk: 'low',
      estBytes: manualItems.reduce(function (a, x) { return a + x.bytes; }, 0),
      items: manualItems,
      note: '只读提示，不会自动清理：AI 模型请用对应工具管理；WSL/Docker 虚拟磁盘请压缩而非删除；ProgramData 是受保护目录，需人工确认。',
    });
  }
  s.sort((a, b) => (b.estBytes || 0) - (a.estBytes || 0));
  return s;
}

function suggestDstOf(d) {
  const m = d.path.match(/^([A-Za-z]):/);
  const drv = m ? m[1].toUpperCase() : 'C';
  const name = d.path.split(/[\\/]+/).filter(Boolean).pop() || '未命名';
  return drv + ':\\整理区\\' + d.cat + '\\' + name;
}

// 散落目录分析：阈值过滤（大小/修改时间）+ 浅层扫描（程序特征 / 主导分类）
async function analyzeLooseDirs() {
  if (looseCandidates.length === 0) return;
  const seen = new Set();
  const uniq = [];
  for (const c of looseCandidates) {
    const k = low(c.path);
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push(c);
  }
  await pool(uniq, async function(c) {
    if (!guard.checkDestructivePath(c.path).ok) return;
    let st;
    try { st = await fsp.stat(c.path); } catch (e) { return; }
    const agg = dirMap.get(low(c.path));
    const bytes = agg && agg.bytes ? agg.bytes : 0;
    const mtimeMs = st.mtimeMs || 0;
    if (bytes < LOOSE_MIN) return;   // 大小阈值
    if (now - mtimeMs < LOOSE_MS) return; // 修改时间阈值
    // 浅层扫描：程序特征计数 + 主导分类（直接子文件扩展名）
    let exeCount = 0, dirHits = 0;
    const catCount = {};
    try {
      const en = await fsp.readdir(c.path, { withFileTypes: true });
      for (const e of en) {
        if (e.isFile()) {
          const ext = extOf(e.name);
          if (PROG_EXT[ext]) exeCount++;
          const c2 = EXT_CAT[ext] || '其他';
          catCount[c2] = (catCount[c2] || 0) + 1;
        } else if (e.isDirectory() && PROG_DIR_HINTS.indexOf(low(e.name)) >= 0) {
          dirHits++;
        }
      }
    } catch (e) { /* 权限：按已收集信息判定 */ }
    // 程序/游戏目录判定：浅层 ≥3 个可执行文件 / 含典型子目录 / 盘根目录名匹配程序特征
    const n = low(c.name);
    const nameHint = c.zone === 'drive' && PROG_NAME_HINTS.some(function(h) {
      return (h.length >= 4 && n.indexOf(h) >= 0) || n.split(/[^a-z0-9\u4e00-\u9fa5]+/).indexOf(h) >= 0;
    });
    const kind = (exeCount >= 3 || dirHits > 0 || nameHint) ? 'program' : 'loose';
    let cat = '其他', best = 0;
    for (const k2 of Object.keys(catCount)) if (catCount[k2] > best) { best = catCount[k2]; cat = k2; }
    cat = ORG_CAT_MAP[cat] || '其他';
    looseDirs.push({ path: c.path, bytes: bytes, modified: new Date(mtimeMs).toISOString().slice(0, 10), kind: kind, cat: cat });
  });
  looseDirs.sort(function(a, b) { return b.bytes - a.bytes });
}

// ---------- Markdown 报告生成 ----------
function fmtBytesMD(n) {
  if (!n || n < 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, k = 0;
  while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
  return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[k];
}
function mdBar(ratio, width) {
  const w = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return '█'.repeat(w) + '░'.repeat(width - w);
}
function buildMarkdown(out, elapsedMs, lang) {
  const i18n = require('./i18n.js');
  const L2 = lang === 'zh' ? '' : '';
  const sm = out.summary || {};
  const L = [];
  L.push('# ' + (lang === 'zh' ? '磁盘扫描报告' : 'Disk Scan Report'));
  L.push('');
  L.push('> ' + (lang === 'zh' ? '生成时间' : 'Generated') + '：' + (out.generatedAt || sm.scannedAt || '—') + ' ｜ ' + (lang === 'zh' ? '耗时' : 'Elapsed') + '：' + (elapsedMs ? (elapsedMs / 1000).toFixed(1) + (lang === 'zh' ? ' 秒' : ' s') : '—') + ' ｜ ' + (lang === 'zh' ? '状态' : 'Status') + '：' + (sm.status || '—'));
  L.push('');
  L.push('## ' + (lang === 'zh' ? '概览' : 'Summary'));
  L.push('');
  L.push('| ' + (lang === 'zh' ? '项目' : 'Item') + ' | ' + (lang === 'zh' ? '数值' : 'Value') + ' |');
  L.push('|---|---|');
  L.push('| ' + (lang === 'zh' ? '扫描范围' : 'Scanned roots') + ' | ' + ((sm.roots || []).join(lang === 'zh' ? '、' : ', ') || '—') + ' |');
  L.push('| ' + (lang === 'zh' ? '总大小' : 'Total size') + ' | ' + fmtBytesMD(sm.totalBytes || 0) + ' |');
  L.push('| ' + (lang === 'zh' ? '文件数' : 'Files') + ' | ' + (sm.totalFiles || 0) + ' |');
  L.push('| ' + (lang === 'zh' ? '目录数' : 'Directories') + ' | ' + (sm.totalDirs || 0) + ' |');
  L.push('| ' + (lang === 'zh' ? '空目录' : 'Empty dirs') + ' | ' + (sm.emptyDirs || 0) + ' |');
  L.push('| ' + (lang === 'zh' ? '应用/游戏库' : 'App/game libraries') + ' | ' + fmtBytesMD(sm.appZoneBytes || 0) + '（' + (sm.appZoneFiles || 0) + (lang === 'zh' ? ' 个文件，仅统计不深度分析' : ' files, stats only') + '） |');
  const sk = sm.skipped || {};
  const skKeys = Object.keys(sk).filter(k2 => sk[k2]);
  if (skKeys.length > 0) L.push('| ' + (lang === 'zh' ? '跳过' : 'Skipped') + ' | ' + skKeys.map(k2 => k2 + ':' + sk[k2]).join(lang === 'zh' ? '，' : ', ') + ' |');
  L.push('');
  if (out.quick === true && out.quickScope) {
    const qs = out.quickScope;
    L.push('## ' + (lang === 'zh' ? '定向快速扫描范围' : 'Quick scan scope'));
    L.push('');
    const bits = [];
    bits.push(lang === 'zh'
      ? '输入根：`' + String(qs.inputRoot || '—') + '`；枚举垃圾根 ' + (qs.rootsFound || 0) + ' 个（' + (qs.profiles || 0) + ' 个用户 profile）'
      : 'input root: `' + String(qs.inputRoot || '—') + '`; junk roots enumerated: ' + (qs.rootsFound || 0) + ' (' + (qs.profiles || 0) + ' user profiles)');
    if (qs.rootsFiltered) {
      bits.push(lang === 'zh' ? '因保留/排除规则过滤 ' + qs.rootsFiltered + ' 个根' : qs.rootsFiltered + ' root(s) filtered by retention rules');
    }
    if (qs.browserProfilesTruncated) {
      bits.push(lang === 'zh'
        ? '⚠ 浏览器 profile 枚举有 ' + qs.browserProfilesTruncated + ' 处达到上限，列表可能不完整'
        : '⚠ browser profile enumeration hit the cap in ' + qs.browserProfilesTruncated + ' location(s); list may be incomplete');
    }
    if (qs.truncated) bits.push(lang === 'zh' ? '⚠ 结果已截断' : '⚠ results truncated');
    L.push('- ' + bits.join(lang === 'zh' ? '；' : '; '));
    L.push('');
    L.push(lang === 'zh'
      ? '定向快速扫描只遍历按规则锚点枚举出的现存垃圾根，不覆盖全盘其余文件；清理仍走同一套白名单/guard/token/回收站校验。'
      : 'Quick junk scan only walks the existing junk roots enumerated by rule anchors and does not cover the rest of the drive; cleanup still uses the same whitelist/guard/token/recycle-bin gates.');
    L.push('');
  }
  const cat = (out.category || []).slice(0, 15);
  const catRest = (out.category || []).slice(15).reduce((a, c) => a + (c.bytes || 0), 0);
  if (cat.length > 0) {
    L.push('## ' + (lang === 'zh' ? '类别统计' : 'Category breakdown'));
    L.push('');
    L.push('| ' + (lang === 'zh' ? '类别' : 'Category') + ' | ' + (lang === 'zh' ? '文件数' : 'Files') + ' | ' + (lang === 'zh' ? '大小' : 'Size') + ' | ' + (lang === 'zh' ? '占比' : 'Share') + ' |');
    L.push('|---|---|---|---|');
    const total = sm.totalBytes || 1;
    for (const c of cat) {
      const pct = c.bytes / total;
      L.push('| ' + c.label + ' | ' + (c.count || 0) + ' | ' + fmtBytesMD(c.bytes) + ' | ' + mdBar(pct, 12) + ' ' + (pct * 100).toFixed(1) + '% |');
    }
    if (catRest > 0) L.push('| ' + (lang === 'zh' ? '其他类别' : 'Others') + ' | — | ' + fmtBytesMD(catRest) + ' | — |');
    L.push('');
  }

  // T6：把规则缺口明确写出来。这不是"补充信息"，而是让分类对自己的诚实度可核查——
  // 若"其他"仍占大头，用户在这里能直接看到是哪几个扩展名造成的、各占多少，
  // 而不是只面对一个没人能处理的百分比。
  const uncat = (out.uncategorizedTop || []).filter(function (u) { return u.bytes > 0; });
  if (uncat.length > 0) {
    L.push('## ' + (lang === 'zh' ? '未分类占用 Top' : 'Uncategorized by size'));
    L.push('');
    L.push('> ' + (lang === 'zh'
      ? '这些扩展名没有任何分类规则覆盖，它们都计入上面的「其他」。列出这一段是为了让规则缺口自己暴露，而不是藏在一个总数里。'
      : 'These extensions match no category rule and are included in "Other" above. Listed so the gaps are visible rather than hidden inside a total.'));
    L.push('');
    L.push('| ' + (lang === 'zh' ? '扩展名' : 'Extension') + ' | ' + (lang === 'zh' ? '大小' : 'Size') + ' | ' +
      (lang === 'zh' ? '文件数' : 'Files') + ' | ' + (lang === 'zh' ? '占总量' : 'Share') + ' |');
    L.push('|---|---|---|---|');
    for (const u of uncat) L.push('| `' + u.ext + '` | ' + fmtBytesMD(u.bytes) + ' | ' + (u.count || 0) + ' | ' + (u.share || 0) + '% |');
    L.push('');
  }
  if (Array.isArray(out.ageBuckets) && out.ageBuckets.length > 0) {
    L.push('## ' + (lang === 'zh' ? '文件年龄分布（按修改时间）' : 'File age distribution (by modified time)'));
    L.push('');
    L.push('| ' + (lang === 'zh' ? '年龄' : 'Age') + ' | ' + (lang === 'zh' ? '大小' : 'Size') + ' | ' + (lang === 'zh' ? '文件数' : 'Files') + ' |');
    L.push('|---|---|---|');
    for (const b of out.ageBuckets) L.push('| ' + b.bucket + ' | ' + fmtBytesMD(b.bytes || 0) + ' | ' + (b.files || 0) + ' |');
    L.push('');
  }
  const tf = (out.topFiles || []).slice(0, 10);
  if (tf.length > 0) {
    L.push('## ' + (lang === 'zh' ? '大文件 Top 10' : 'Largest files (Top 10)'));
    L.push('');
    L.push('| # | ' + (lang === 'zh' ? '文件' : 'File') + ' | ' + (lang === 'zh' ? '大小' : 'Size') + ' |');
    L.push('|---|---|---|');
    tf.forEach((f, i) => L.push('| ' + (i + 1) + ' | `' + f.path + '` | ' + fmtBytesMD(f.bytes) + ' |'));
    L.push('');
  }
  const td = (out.topDirs || []).slice(0, 10);
  if (td.length > 0) {
    L.push('## ' + (lang === 'zh' ? '大目录 Top 10' : 'Largest directories (Top 10)'));
    L.push('');
    L.push('| # | ' + (lang === 'zh' ? '目录' : 'Directory') + ' | ' + (lang === 'zh' ? '大小' : 'Size') + ' | ' + (lang === 'zh' ? '文件' : 'Files') + ' |');
    L.push('|---|---|---|---|');
    td.forEach((d, i) => L.push('| ' + (i + 1) + ' | `' + d.path + '` | ' + fmtBytesMD(d.bytes) + ' | ' + (d.files || 0) + ' |'));
    L.push('');
  }
  // 可执行摘要：每类一行“可释放 / 风险 / 动作”，由 lib/report.js 统一派生（与 CLI/GUI/HTML 同源）。
  const execSum = require('./report.js').executiveSummary(out);
  const ACTION_LABEL = {
    'clean': lang === 'zh' ? '清理（移入回收站）' : 'clean (to recycle bin)',
    'empty-recycle-bin': lang === 'zh' ? '清空回收站（不可逆）' : 'empty recycle bin (irreversible)',
    'organize': lang === 'zh' ? '整理（可回滚）' : 'organize (rollbackable)',
    'review': lang === 'zh' ? '人工确认' : 'review manually',
  };
  if (execSum.length) {
    L.push('## ' + (lang === 'zh' ? '可执行摘要' : 'Actionable summary'));
    L.push('');
    L.push('| ' + (lang === 'zh' ? '项目' : 'Item') + ' | ' + (lang === 'zh' ? '可释放' : 'Reclaimable') + ' | ' + (lang === 'zh' ? '风险' : 'Risk') + ' | ' + (lang === 'zh' ? '建议动作' : 'Action') + ' |');
    L.push('|---|---|---|---|');
    for (const x of execSum) {
      L.push('| ' + x.title + ' | ' + (x.estBytes != null ? fmtBytesMD(x.estBytes) : '—') + ' | ' + x.risk + ' | ' + (ACTION_LABEL[x.action] || x.action) + ' |');
    }
    L.push('');
  }
  const sugg = out.suggestions || [];
  if (sugg.length > 0) {
    L.push('## ' + (lang === 'zh' ? '智能建议（' + sugg.length + ' 类）' : 'Smart suggestions (' + sugg.length + ')'));
    L.push('');
    sugg.forEach((s, i) => {
      L.push('### ' + (i + 1) + '. ' + (s.title || s.type) + (s.risk ? (lang === 'zh' ? '（风险：' + s.risk + '）' : ' (risk: ' + s.risk + ')') : ''));
      if (s.note) L.push('');
      if (s.note) L.push(s.note);
      if (s.estBytes != null) { L.push(''); L.push('- ' + (lang === 'zh' ? '涉及大小' : 'Estimated size') + '：' + fmtBytesMD(s.estBytes)); }
      if (s.type === 'organize-folders' && Array.isArray(s.items) && s.items.length > 0) {
        L.push('');
        L.push('| ' + (lang === 'zh' ? '目录' : 'Directory') + ' | ' + (lang === 'zh' ? '大小' : 'Size') + ' | ' + (lang === 'zh' ? '修改日期' : 'Modified') + ' | ' + (lang === 'zh' ? '类型' : 'Type') + ' | ' + (lang === 'zh' ? '去向/提示' : 'Target / note') + ' |');
        L.push('|---|---|---|---|---|');
        for (const it of s.items) {
          const kind = it.kind === 'program' ? (lang === 'zh' ? '⚠ 程序目录' : '⚠ program dir') : (lang === 'zh' ? '✅ 可整理' : '✅ movable');
          const dst = it.kind === 'program' ? (it.warn || (lang === 'zh' ? '仅提示，不移动' : 'info only')) : ('→ `' + (it.suggestDst || '') + '`');
          L.push('| `' + it.path + '` | ' + fmtBytesMD(it.bytes) + ' | ' + (it.modified || '—') + ' | ' + kind + ' | ' + dst + ' |');
        }
      } else if (s.type === 'duplicates' && Array.isArray(s.groups) && s.groups.length > 0) {
        L.push('');
        L.push('| ' + (lang === 'zh' ? '保留' : 'Keep') + ' | ' + (lang === 'zh' ? '可删除数' : 'Removable') + ' | ' + (lang === 'zh' ? '每组大小' : 'Group size') + ' |');
        L.push('|---|---|---|');
        for (const g of s.groups.slice(0, 10)) {
          L.push('| `' + g.keep + '` | ' + (g.removable ? g.removable.length : 0) + ' 个 | ' + fmtBytesMD(g.size) + ' |');
        }
      } else if (s.type === 'unused-programs' && Array.isArray(s.items) && s.items.length > 0) {
        L.push('');
        L.push(lang === 'zh' ? '| 程序 | 版本 | 安装日期 | 大小 | 上次运行 | 依据 |' : '| Program | Version | Installed | Size | Last run | Evidence |');
        L.push('|---|---|---|---|---|---|');
        for (const it of s.items.slice(0, 20)) {
          const ev = it.evidence === 'prefetch' ? 'Prefetch'
            : it.evidence === 'userassist' ? 'UserAssist'
            : it.evidence === 'prefetch-unavailable' ? (lang === 'zh' ? '无 Prefetch 数据' : 'no Prefetch data')
            : (lang === 'zh' ? '无记录' : 'no record');
          const run = it.lastRun ? (it.lastRun + (it.lastRunDays != null ? (lang === 'zh' ? '（' + it.lastRunDays + ' 天前）' : ' (' + it.lastRunDays + 'd ago)') : '')) : '—';
          L.push('| ' + (it.name || '') + ' | ' + (it.version || '—') + ' | ' + (it.installDate || '—') + ' | ' +
            (it.sizeBytes != null ? fmtBytesMD(it.sizeBytes) : '—') + ' | ' + run + ' | ' + ev + ' |');
        }
      } else if (s.type === 'manual-cleanup' && Array.isArray(s.items) && s.items.length > 0) {
        L.push('');
        L.push(lang === 'zh' ? '| 项目 | 大小 | 路径示例 | 建议 |' : '| Item | Size | Example path | Hint |');
        L.push('|---|---|---|---|');
        for (const it of s.items.slice(0, 20)) {
          const ex = (Array.isArray(it.paths) && it.paths.length) ? ('`' + it.paths[0] + '`' + (it.pathCount > 1 ? ' …' : '')) : '—';
          L.push('| ' + it.label + ' | ' + fmtBytesMD(it.bytes) + ' | ' + ex + ' | ' + (it.hint || '') + ' |');
        }
      } else if (Array.isArray(s.items) && s.items.length > 0 && s.items[0].path !== undefined) {
        L.push('');
        L.push('| 路径 | 大小 |');
        L.push('|---|---|');
        for (const it of s.items.slice(0, 20)) {
          L.push('| `' + it.path + '` | ' + (it.bytes != null ? fmtBytesMD(it.bytes) : '—') + ' |');
        }
      } else if (Array.isArray(s.items) && s.items.length > 0 && s.items[0].label !== undefined) {
        L.push('');
        L.push('| 项目 | 大小 |');
        L.push('|---|---|');
        for (const it of s.items.slice(0, 20)) {
          L.push('| ' + it.label + ' | ' + fmtBytesMD(it.bytes) + ' |');
        }
      }
      L.push('');
    });
  }
  // 问题文件（只读体检；仅当报告带 oddities 字段时渲染，例如 `report --oddities`）。
  if (out.oddities && out.oddities.counts) {
    const oc = out.oddities.counts;
    L.push('## ' + (lang === 'zh' ? '问题文件（只读）' : 'Odd files (read-only)'));
    L.push('');
    L.push('| ' + (lang === 'zh' ? '类型' : 'Kind') + ' | ' + (lang === 'zh' ? '数量' : 'Count') + ' |');
    L.push('|---|---|');
    L.push('| ' + (lang === 'zh' ? '空文件' : 'Empty files') + ' | ' + (oc.emptyFiles || 0) + ' |');
    L.push('| ' + (lang === 'zh' ? '不可读' : 'Unreadable') + ' | ' + (oc.unreadable || 0) + ' |');
    L.push('| ' + (lang === 'zh' ? '失效链接' : 'Broken links') + ' | ' + (oc.brokenLinks || 0) + ' |');
    const odEx = [].concat(out.oddities.emptyFiles || [], out.oddities.unreadable || [], out.oddities.brokenLinks || []).slice(0, 5);
    if (odEx.length) {
      L.push('');
      for (const e of odEx) L.push('- `' + e.path + '`');
    }
    if (out.oddities.timedOut) {
      L.push('');
      L.push(lang === 'zh' ? '> ⚠ 达到时间预算提前停止，问题文件结果不完整。' : '> ⚠ Stopped early at the time budget; odd-file results are incomplete.');
    } else if (out.oddities.truncated) {
      L.push('');
      L.push(lang === 'zh' ? '> ⚠ 结果达到上限被截断，问题文件结果不完整。' : '> ⚠ Results hit a limit and were truncated; odd-file results are incomplete.');
    }
    L.push('');
  }
  L.push('---');
  L.push('*由磁盘分析助手生成。完整 JSON 建议明细见同目录 .json 报告文件。*');
  return L.join('\n');
}

// ---------- 快捷方式修复（--fix-shortcuts / --restore-shortcuts） ----------
// 扫描桌面/开始菜单/任务栏固定中的 .lnk，把指向被移动目录的快捷方式重写到新路径（PowerShell WScript.Shell COM）
const LNK_ROOTS = (function() {
  const out = [];
  const env = process.env;
  if (env.USERPROFILE) out.push(env.USERPROFILE + '\\Desktop');
  if (env.PUBLIC) out.push(env.PUBLIC + '\\Desktop');
  if (env.APPDATA) out.push(env.APPDATA + '\\Microsoft\\Windows\\Start Menu\\Programs');
  if (env.ProgramData) out.push(env.ProgramData + '\\Microsoft\\Windows\\Start Menu\\Programs');
  if (env.APPDATA) out.push(env.APPDATA + '\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar');
  return out.filter(Boolean);
})();
function collectLnkFiles() {
  const out = [];
  for (const root of LNK_ROOTS) {
    const stack = [root];
    while (stack.length > 0 && out.length < 4000) {
      const d = stack.pop();
      let en;
      try { en = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
      for (const e of en) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { stack.push(p); }
        else if (e.isFile() && low(e.name).endsWith('.lnk')) out.push(p);
      }
    }
  }
  return out;
}
function psB64(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}
function escPSStr(s) {
  return String(s).replace(/'/g, "''");
}
function runPS(script) {
  const cp = require('child_process');
  // D 整改：COM 快捷方式脚本同样必须有超时（与 clean 的 PowerShell 120s 对齐），
  // 不能因为某个 .lnk 卡住而让回滚/整理无限阻塞。
  // 真机发现：统一 UTF-8 输出编码，避免本地化异常消息按 GBK 输出后被 Node 按 UTF-8 解码成乱码。
  const full = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ' + String(script || '');
  return cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', psB64(full)], { encoding: 'utf8', maxBuffer: 16 << 20, windowsHide: true, timeout: 120000 }) || '';
}
function psDataFile(obj) {
  // 数据写入临时文件，PowerShell 从文件读取（避免 -EncodedCommand 超长）。
  // 用 wx + 足够熵的唯一名：旧实现 Date.now()+Math.random() 可预测且非独占创建，
  // 并发/预置同名文件会被覆盖（评审 P3-6）。
  const os = require('os');
  for (let i = 0; i < 5; i++) {
    const tmpFile = path.join(os.tmpdir(), 'dsk-psdata-' + process.pid + '-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex') + '.json');
    try {
      fs.writeFileSync(tmpFile, JSON.stringify(obj), { encoding: 'utf8', flag: 'wx' });
      return tmpFile;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
    }
  }
  throw new Error('无法创建唯一的临时数据文件（dsk-psdata）');
}
async function fixShortcuts(pairs) {
  // pairs: [{src, dst}] —— 把 TargetPath 前缀为 src 的 .lnk 重写到 dst
  const lnks = collectLnkFiles();
  if (lnks.length === 0) return { ok: true, scanned: 0, fixed: [] };
  const tmpFile = psDataFile({ pairs: pairs, lnks: lnks });
  const resFile = tmpFile + '.out.json';
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$sh = New-Object -ComObject WScript.Shell',
    "$data = Get-Content -Raw -Encoding UTF8 -LiteralPath '" + escPSStr(tmpFile) + "' | ConvertFrom-Json",
    '$fixed = @()',
    'foreach ($lnk in $data.lnks) {',
    '  try {',
    '    $s = $sh.CreateShortcut($lnk)',
    '    $t = [string]$s.TargetPath',
    '    if (-not $t) { continue }',
    '    $t2 = [Environment]::ExpandEnvironmentVariables($t)',
    '    $newTarget = $t2',
    '    $hit = $false',
    '    foreach ($p in $data.pairs) {',
    '      $src = [string]$p.src',
    "      if ($src -and $t2.Length -ge $src.Length -and $t2.Substring(0, $src.Length) -eq $src -and ($t2.Length -eq $src.Length -or $t2.Substring($src.Length, 1) -eq '\\')) {",
    "        $newTarget = ([string]$p.dst).TrimEnd('\\') + $t2.Substring($src.Length)",
    '        $s.TargetPath = $newTarget',
    '        $s.Save()',
    '        $hit = $true',
    '        break',
    '      }',
    '    }',
    '    if ($hit) { $fixed += [pscustomobject]@{ lnk = $lnk; oldTarget = $t; newTarget = $newTarget; oldArgs = [string]$s.Arguments; oldWorkDir = [string]$s.WorkingDirectory; oldIcon = [string]$s.IconLocation } }',
    '  } catch { }',
    '}',
    "$json = $fixed | ConvertTo-Json -Compress -Depth 4",
    "$null = [System.IO.File]::WriteAllText('" + escPSStr(resFile) + "', $json, (New-Object System.Text.UTF8Encoding($false)))"
  ].join('\n');
  try {
    runPS(script);
    let fixed = [];
    try {
      const raw = fs.readFileSync(resFile, 'utf8').trim();
      if (raw) { fixed = JSON.parse(raw); if (!Array.isArray(fixed)) fixed = fixed ? [fixed] : []; }
    } catch (e) { fixed = []; }
    return { ok: true, scanned: lnks.length, fixed: fixed };
  } catch (e) {
    return { ok: false, error: '快捷方式修复失败：' + (e && e.message ? e.message : String(e)), scanned: lnks.length, fixed: [] };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(resFile); } catch (e) { /* ignore */ }
  }
}
async function restoreShortcuts(fixes) {
  // fixes: [{lnk, oldTarget, oldArgs, oldWorkDir, oldIcon}] —— 写回旧目标。
  // D 整改：逐条输出 RESTORE <i> OK|FAIL，返回 items/failed/expected，供调用方核对期望数；
  // 旧实现只输出 RESTORED 总数，部分失败（甚至 0/1）仍被当成成功并把批次从映射里清掉。
  if (!fixes || fixes.length === 0) return { ok: true, restored: 0, expected: 0, items: [], failed: [] };
  const tmpFile = psDataFile(fixes);
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$sh = New-Object -ComObject WScript.Shell',
    "$parsedFixes = Get-Content -Raw -Encoding UTF8 -LiteralPath '" + escPSStr(tmpFile) + "' | ConvertFrom-Json",
    '$fixes = @($parsedFixes)',
    '$ok = 0',
    'for ($i = 0; $i -lt $fixes.Count; $i++) {',
    '  $f = $fixes[$i]',
    '  try {',
    '    $s = $sh.CreateShortcut([string]$f.lnk)',
    '    if ($f.oldTarget) { $s.TargetPath = [string]$f.oldTarget }',
    "    $s.Arguments = if ($f.oldArgs) { [string]$f.oldArgs } else { '' }",
    '    if ($f.oldWorkDir) { $s.WorkingDirectory = [string]$f.oldWorkDir }',
    '    if ($f.oldIcon) { $s.IconLocation = [string]$f.oldIcon }',
    '    $s.Save()',
    '    $ok++',
    '    Write-Output ("RESTORE " + $i + " OK")',
    '  } catch { Write-Output ("RESTORE " + $i + " FAIL " + $_.Exception.Message) }',
    '}',
    "Write-Output ('RESTORED ' + $ok)"
  ].join('\n');
  try {
    const out = runPS(script);
    const lineRe = /(?:^|\r?\n)RESTORE (\d+) (OK|FAIL)(?: ([^\r\n]*))?/g;
    const lines = new Map();
    let lm;
    while ((lm = lineRe.exec(String(out || '')))) {
      const i = Number(lm[1]);
      if (Number.isFinite(i)) lines.set(i, { ok: lm[2] === 'OK', reason: (lm[3] || '').trim() || null });
    }
    const m = String(out || '').match(/RESTORED\s+(\d+)/);
    const reported = m ? Number(m[1]) : null;
    const items = fixes.map(function (f, i) {
      let row = lines.get(i);
      if (!row) {
        // 兼容旧输出/替身只回 RESTORED n：前 n 项视为成功，其余视为未确认失败
        if (lines.size === 0 && reported !== null) row = { ok: i < reported, reason: i < reported ? null : '未返回逐项结果' };
        else row = { ok: false, reason: '未返回该快捷方式恢复结果' };
      }
      return { index: i, lnk: f && f.lnk, ok: row.ok, reason: row.reason };
    });
    const failedItems = fixes.filter(function (_, i) { return !items[i].ok; });
    const restored = items.filter(function (x) { return x.ok; }).length;
    return { ok: true, restored: restored, expected: fixes.length, items: items, failed: failedItems };
  } catch (e) {
    return {
      ok: false, error: '快捷方式恢复失败：' + (e && e.message ? e.message : String(e)),
      restored: 0, expected: fixes.length, items: [], failed: fixes.slice(),
    };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (e) { /* ignore */ }
  }
}

// MFT 预扫（阶段 0）。返回 { overview, reason }，二者恰有一个非空：
//   · overview 非空 → 成功拿到概览（已写进进度文件）
//   · reason  非空 → 没跑或跑失败，给出可解释原因（不静默缺失）
//
// 为什么这个设计：MFT 直读比目录遍历快约 8 倍（ROADMAP.md:174 实测 5.5-8.4s vs 43.1s），
// 但它只产出 总量/分类/扩展名/Top 目录/Top 文件 —— junk 点、空目录、时间分布、
// 智能建议、整理候选**全部依赖 walk() 的逐目录统计**，MFT 拿不到。
// 所以它只用来"加速首屏"，绝不替代最终结果：已知遗漏约 1.9 万条记录（98%+ 覆盖）。
function runMftPrepass() {
  // v0.22：定向快速扫描的根是枚举出的垃圾目录（不是盘符根），不做 MFT 概览预扫
  if (quickMode) return { overview: null, reason: '定向快速垃圾扫描不做 MFT 概览预扫（根为枚举出的垃圾目录）' };
  if (!shouldTryMft()) return { overview: null, reason: mftSkipReason() };
  try {
    const mft = require('./mftscan.js');
    const tMft = Date.now();
    // --refresh：忽略 MFT 增量缓存，强制全量重读（缓存只影响概览层，不影响 walk）。
    const r = mft.scan(roots[0], { shouldCancel: cancelRequested, refresh: args.indexOf('--refresh') >= 0 });
    if (!r || !r.ok) {
      return { overview: null, reason: (r && r.error) || 'MFT 扫描未返回结果' };
    }
    // 两阶段有个必须显式处理的风险：MFT 只按**扩展名**分类（categoryMap），
    // 而 walk 的 finalize 按**目录语境**细分（DIR_CAT_RULES：appdata→应用数据、
    // program files→程序目录、.vhd→虚拟磁盘…）。实测同一块 C 盘：
    //   MFT 291 GB vs walk 383 GB，差 24%——差的全是"无扩展名 48.7 GB /
    //   虚拟磁盘 34.4 GB / 应用数据 29.6 GB"这些 MFT 归进"其他"的部分。
    // 就这样并排展示会让人以为"工具算错了"，所以必须把粒度差异写进字段与文案。
    const overview = {
      drive: r.drive,
      elapsedMs: Date.now() - tMft,
      summary: r.summary,
      category: (r.category || []).slice(0, 15),
      topDirs: (r.topDirs || []).slice(0, 20),
      // 缓存模式（hit/incremental/full）：概览可能来自 MFT 增量快照，必须如实标注。
      cache: r.cache || null,
      // P2-2：$MFT 基础记录含 ATTRIBUTE_LIST 时 runlist 可能不完整，告警随概览透出。
      runlistTruncated: r.runlistTruncated === true ? true : undefined,
      warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined,
      granularity: 'coarse',
      note: 'MFT 概览：按扩展名粗分类，不含目录语境（appdata/program files 等会被算进"其他"），' +
        '所以分类占比与最终报告不同；总量也略少（MFT 对碎片化 $MFT 的覆盖不是 100%）。' +
        '定位"空间去哪了"请看最终报告的 category；本概览只用于尽早给出方向。'
    };
    writeProgressPhase('mft', overview);
    return { overview: overview, reason: null };
  } catch (e) {
    if (e && (e.code === 'CANCELLED' || e.message === 'CANCELLED')) {
      return { overview: null, reason: '扫描已取消（MFT 阶段）', cancelled: true };
    }
    return { overview: null, reason: e && e.message ? e.message : String(e) };
  }
}

async function main() {
  resetState();
  const drivesLib = require('./drives.js');
  // --roots-json：路径本身可能含分号（Windows 文件名允许），用 ';' 拼接会被拆成两个
  // 不存在的根（评审 P3-6）。CLI/serve/MCP/schedule 统一改传 JSON 数组；--roots 保留
  // 兼容直接调用 `node lib/engine-core.js --roots "C:\;D:\"`。
  const rootsJson = opt('--roots-json', '');
  if (rootsJson) {
    let parsedRoots;
    try { parsedRoots = JSON.parse(rootsJson); } catch (e) { return { exitCode: 1, error: '--roots-json 不是合法 JSON' }; }
    if (!Array.isArray(parsedRoots)) return { exitCode: 1, error: '--roots-json 必须是字符串数组' };
    roots = parsedRoots.filter(function (r) { return typeof r === 'string' && r; }).map(function (r) { return drivesLib.normalizeRoot(r); });
  } else {
    roots = (opt('--roots', '') || '').split(';').filter(Boolean).map(function (r) { return drivesLib.normalizeRoot(r); });
  }
  // 扫描根必须真实存在、可访问且是目录：旧实现把不存在的根当“0 个文件”成功返回，还会用
  // 全零报告覆盖上一份好报告；普通文件根同理（statSync 通过但 walk 静默读 0 文件）。
  if (roots.length) {
    const bad = [];
    for (const r of roots) {
      try {
        const st = fs.statSync(r);
        if (!st.isDirectory()) bad.push(r + '（不是目录）');
      } catch (e) { bad.push(r + '（' + ((e && e.code) || (e && e.message) || '不可访问') + '）'); }
    }
    if (bad.length) return { exitCode: 1, error: '扫描根不存在或不可访问：' + bad.join('；') };
  }
  // 与 config.normPrefixes 同一规范化：去掉尾部斜杠，否则 `--exclude "D:\foo\"` 永远匹配不上。
  excludes = (opt('--exclude', '') || '').split(';').map(s => s && s.toLowerCase().replace(/[\\/]+$/, '')).filter(Boolean);
  progressFile = opt('--progress', '') || '';
  reportFile = opt('--report', '') || '';
  cancelFile = opt('--cancel-file', '') || '';
  withTime = args.indexOf('--time') >= 0;
  suggestMode = args.indexOf('--suggest') >= 0;
  quickMode = args.indexOf('--quick') >= 0;
  quickInfo = null;
  const lang = i18nDetect(args.indexOf('--lang') >= 0 ? (args[args.indexOf('--lang') + 1] || '') : '');
  // 规则配置文件覆盖（阈值 + exclude 白名单 + 扫描开关）
  mftPrepassEnabled = true;
  try {
    const cfgLib = require('./config.js');
    const cfg = cfgLib.load(opt('--config', ''));
    if (cfg) {
      if (cfg.scan && typeof cfg.scan.mftPrepass === 'boolean') mftPrepassEnabled = cfg.scan.mftPrepass;
      const t = cfg.thresholds || {};
      // 0 是合法配置值：旧写法 `if (t.STALE_MIN_DAYS)` 把 0 当 falsy 忽略，
      // 于是"保存成功"却仍按默认值运行。用显式 number 判断。
      const num = function (v) { return v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null; };
      if (num(t.staleMinDays) !== null) STALE_MS = num(t.staleMinDays) * DAYS;
      if (num(t.staleMinBytes) !== null) STALE_LARGE_MIN = num(t.staleMinBytes);
      if (num(t.dupMinBytes) !== null) DUP_MIN_SIZE = num(t.dupMinBytes);
      if (num(t.looseMinDays) !== null) LOOSE_MS = num(t.looseMinDays) * DAYS;
      if (num(t.looseMinBytes) !== null) LOOSE_MIN = num(t.looseMinBytes);
      if (num(t.oldMinDays) !== null) OLD_MS = num(t.oldMinDays) * DAYS;
      if (num(t.oldMinBytes) !== null) OLD_MIN = num(t.oldMinBytes);
      const exP = cfgLib.normPrefixes(cfg.exclude);
      if (exP.length) excludes = excludes.concat(exP);
    }
  } catch (e) { /* 配置加载失败按默认值运行 */ }
  const t0 = Date.now();
  const modeDir = opt('--dir', '');
  if (modeDir) {
    try {
      const st = fs.statSync(modeDir);
      if (!st.isDirectory()) return { exitCode: 1, error: '扫描目录不存在或不可访问：' + modeDir + '（不是目录）' };
    } catch (e) {
      return { exitCode: 1, error: '扫描目录不存在或不可访问：' + modeDir + '（' + ((e && e.code) || (e && e.message) || '不可访问') + '）' };
    }
  }
  const modeOrganize = args.indexOf('--organize') >= 0;
  if (modeOrganize) {
    // 整理模式：执行 [{src,dst}] 移动（同盘 rename；跨盘 copy+unlink），
    // 追加写入映射文件（供回滚），输出结果。
    const planFile = opt('--plan', '');
    const mapFile = opt('--map', '');
    if (!planFile || !mapFile) return { exitCode: 1, error: '缺少 --plan/--map 参数' };
    let plan;
    try { plan = JSON.parse(fs.readFileSync(planFile, 'utf8')); } catch (e) { return { exitCode: 1, error: '无法读取整理计划: ' + (e.message || e) }; }
    if (!Array.isArray(plan) || plan.length === 0) return { exitCode: 1, error: '整理计划为空' };
    // 评审 A3：此处曾自留一份 7 段 DANGER 名单（缺 windows.old/boot/efi/recovery/perflogs/
    // msocache/config.msi/$windows.~bt/~ws 共 9 段），且与实际闸门 guard.js 不联动。
    // 现统一走 guard，与 clean/organize/dedup/serve 完全一致。
    const DANGER = guard.PROTECTED_SEGMENTS;
    const moved = [], failed = [], duplicated = [];
    async function existsP(p) { try { await fsp.access(p); return true; } catch (e) { return false; } }
    // 确保目标父目录存在：已存在（含盘根）时跳过 mkdir——对盘根 recursive mkdir 会抛 EPERM
    async function ensureParent(dst) {
      const parent = path.dirname(dst);
      try {
        const s = await fsp.stat(parent);
        if (s.isDirectory()) return;
      } catch (e) { /* 不存在则创建 */ }
      await fsp.mkdir(parent, { recursive: true });
    }
    async function movePath(src, dst, st) {
      const sameRoot = path.parse(src).root.toLowerCase() === path.parse(dst).root.toLowerCase();
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          if (sameRoot) {
            try {
              await fsp.rename(src, dst);
            } catch (e1) {
              if (await existsP(dst)) throw e1; // dst 已存在禁止 fallback（避免复制合并）
              if (st.isDirectory()) {
                await fsp.cp(src, dst, { recursive: true });
                await fsp.rm(src, { recursive: true });
              } else {
                await fsp.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
                await fsp.unlink(src);
              }
            }
          } else if (st.isDirectory()) {
            // 跨盘目录：递归 copy + 删除源（Node ≥16.7 的 fs.cp）
            await fsp.cp(src, dst, { recursive: true });
            await fsp.rm(src, { recursive: true });
          } else {
            await fsp.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
            await fsp.unlink(src);
          }
          return;
        } catch (e) {
          if (attempt >= 4) throw e;
          // 瞬时锁（Defender/索引服务扫描）等待后重试——窗口逐步加大，避免反复触发扫描
          await new Promise(function(r) { setTimeout(r, 2000 * attempt) });
        }
      }
    }
    for (const item of plan) {
      const src = item && item.src, dst = item && item.dst;
      if (!src || !dst || src === dst) { failed.push({ src: src, dst: dst, reason: '无效路径' }); continue; }
      const gateSrc = guard.checkDestructivePath(src);
      const gateDst = guard.checkDestructivePath(dst);
      if (!gateSrc.ok || !gateDst.ok) {
        const bad = !gateSrc.ok ? gateSrc.error : gateDst.error;
        failed.push({ src: src, dst: dst, reason: /云同步/.test(bad) ? '涉及 OneDrive 云同步目录' : '涉及系统目录' });
        continue;
      }
      try {
        await fsp.access(src);
        if (await existsP(dst)) { failed.push({ src: src, dst: dst, reason: '目标已存在' }); continue; }
        await ensureParent(dst);
        const st = await fsp.stat(src);
        await movePath(src, dst, st);
        moved.push({ src: src, dst: dst });
      } catch (e) {
        // v0.7.0（v7-7）：跨盘移动是"先 copy 再 unlink 源"。若 copy 成功而 unlink/rm 失败，
        // 会**留下两份副本**——而重试又被 COPYFILE_EXCL 卡成 EEXIST，最终用户只看到
        // `fail: EEXIST`，既不知道副本已经在目标盘上，也不知道源还在。
        // 这里显式识别该状态并说清楚：两份都在，请人工确认后删其一。
        let reason = (e && e.code) || (e && e.message) || String(e);
        try {
          if (await existsP(dst)) {
            let bothIntact = false;
            try {
              const sst = await fsp.stat(src);        // 源仍在？（unlink 失败的话它还在）
              const dst2 = await fsp.stat(dst);
              bothIntact = sst.isDirectory() ? dst2.isDirectory() : dst2.size === sst.size;
            } catch (e2) { bothIntact = false; }
            if (bothIntact) {
              reason = '已复制但源未删除（两份副本并存）：源 ' + src + ' / 目标 ' + dst +
                ' —— 请确认后删除其一（本工具未自行删除，以免误删）';
              duplicated.push({ src: src, dst: dst });
            }
          }
        } catch (e2) { /* 探测失败就退回原始原因 */ }
        failed.push({ src: src, dst: dst, reason: reason });
      }
    }
    let map = [];
    try { map = JSON.parse(fs.readFileSync(mapFile, 'utf8')); if (!Array.isArray(map)) map = []; } catch (e) { map = []; }
    // 仅当确有移动时才追加回滚记录（空批次不写，避免污染最后一批）
    // 评审 B3：改为原子写。旧实现直接 writeFileSync，进程在写入中途被杀就会留下
    // 半截 JSON —— 回滚读取时 JSON.parse 失败被 catch 成空数组，于是"静默变成没有记录"，
    // 已经移动过的文件永远回不来。现写临时文件再 rename（同目录 rename 在 NTFS 上原子替换）。
    let mapWriteError = null;
    if (moved.length > 0) {
      map.push({ ts: new Date().toISOString(), items: moved });
      try { writeFileAtomic(mapFile, JSON.stringify(map, null, 2)); } catch (e) {
        // D 整改：映射写入失败不能静默吞掉（否则已移动项无法回滚却仍宣称可回滚）。
        mapWriteError = (e && e.message) ? e.message : String(e);
      }
    }
    return { exitCode: 0, data: { ok: true, movedCount: moved.length, failedCount: failed.length, moved: moved.slice(0, 200), failed: failed.slice(0, 50), duplicatedCount: duplicated.length, duplicated: duplicated.slice(0, 50), mapFile: mapFile, mapWriteError: mapWriteError || undefined } };
  }
  const fixFile = opt('--fix-shortcuts', '');
  if (fixFile) {
    // 快捷方式修复模式：pairs [{src,dst}]，把指向 src 前缀的 .lnk 重写到 dst；
    // 修改记录追加到 --map 最后一批的 shortcuts 字段（供回滚恢复）。
    let pairs;
    try { pairs = JSON.parse(fs.readFileSync(fixFile, 'utf8')); } catch (e) { return { exitCode: 1, error: '无法读取快捷方式修复清单: ' + (e.message || e) }; }
    if (!Array.isArray(pairs) || pairs.length === 0) return { exitCode: 0, data: { ok: true, scanned: 0, fixed: [], note: '无修复项' } };
    const r = await fixShortcuts(pairs);
    const mapFile2 = opt('--map', '');
    let fixMapWriteError = null;
    if (mapFile2 && Array.isArray(r.fixed) && r.fixed.length > 0) {
      try {
        let map = [];
        try { map = JSON.parse(fs.readFileSync(mapFile2, 'utf8')); if (!Array.isArray(map)) map = []; } catch (e) { map = []; }
        if (map.length > 0) {
          const last = map[map.length - 1];
          if (!last.shortcuts) last.shortcuts = [];
          last.shortcuts = last.shortcuts.concat(r.fixed);
          writeFileAtomic(mapFile2, JSON.stringify(map, null, 2));
        }
      } catch (e) { fixMapWriteError = (e && e.message) ? e.message : String(e); }
    }
    if (r && r.ok === false) return { exitCode: 1, error: r.error || '快捷方式修复失败', data: r };
    return { exitCode: 0, data: Object.assign({}, r, fixMapWriteError ? { mapWriteError: fixMapWriteError } : {}) };
  }
  const restoreFile = opt('--restore-shortcuts', '');
  if (restoreFile) {
    let fixes;
    try { fixes = JSON.parse(fs.readFileSync(restoreFile, 'utf8')); } catch (e) { return { exitCode: 1, error: '无法读取恢复清单: ' + (e.message || e) }; }
    const r = await restoreShortcuts(Array.isArray(fixes) ? fixes : []);
    if (r && r.ok === false) return { exitCode: 1, error: r.error || '快捷方式恢复失败', data: r };
    return { exitCode: 0, data: r };
  }
  if (modeDir) {
    // 下钻模式：输出目标目录的直接子目录聚合 + 直接子文件列表
    await walk(modeDir, splitSegs(modeDir), 0, false);
    const base = low(modeDir).replace(/[\\/]+$/, '');
    const prefix = base + '\\';
    const direct = [];
    dirMap.forEach(function(v, k) {
      if (k.indexOf(prefix) === 0 && k.slice(prefix.length).indexOf('\\') < 0) direct.push({ name: v.path.slice(v.path.lastIndexOf('\\') + 1), bytes: v.bytes, files: v.files, dirs: v.dirs, cat: v.cat });
    });
    direct.sort((a, b) => b.bytes - a.bytes);
    let fileEntries = [];
    try {
      const en = await fsp.readdir(modeDir, { withFileTypes: true });
      for (const e of en) {
        if (e.isFile()) {
          let st;
          try { st = await fsp.stat(path.join(modeDir, e.name)); } catch (err) { continue; }
          fileEntries.push({ name: e.name, bytes: st.size });
        }
      }
    } catch (e) { /* 权限 */ }
    fileEntries.sort((a, b) => b.bytes - a.bytes);
    return { exitCode: 0, data: { ok: true, path: modeDir, dirs: direct.slice(0, 200), files: fileEntries.slice(0, 200) } };
  }
  // 扫描前必须有至少一个根：空根会产出全 0 报告并覆盖最近一次有效报告，
  // 调用方（如 MCP 省略 roots）必须在这里被拒绝，而不是静默"成功"。
  if (!roots.length) return { exitCode: 1, error: '未指定扫描根目录（--roots 为空）' };
  // v0.22：定向快速垃圾扫描（--quick）：把单个卷根/目录根替换为按规则锚点枚举出的
  // 现存垃圾根（每用户 Temp/开发缓存/浏览器 profile 缓存 + Windows Temp/Prefetch/Update 缓存），
  // 再用同一套 walk 产出正常 schema 报告（quick:true、summary.roots=垃圾根）。
  // 不做 MFT 驱动清理：MFT 粗分类、无目录语境、覆盖约 98%+，不能作为清理白名单来源。
  if (quickMode) {
    if (roots.length !== 1) return { exitCode: 1, error: '--quick 需要且仅需要一个扫描根（如 C:\\ 或目录根）' };
    const qr = require('./quick-roots.js').enumerate(roots[0]);
    if (!qr.ok) return { exitCode: 1, error: qr.error };
    // A 整改：快扫枚举出的根同样受 --exclude 保留前缀否决（受保护系统路径仍可被扫描只读统计，
    // 真正写入由 clean 的统一安全校验拒绝）。
    const qEx = excludes.slice();
    const allowedQuickRoots = qr.roots.filter(function (r) {
      const rk = low(guard.normalizeLexical(r)).replace(/[\\/]+$/, '');
      for (const ex of qEx) { if (rk === ex || rk.indexOf(ex + '\\') === 0) return false; }
      return true;
    });
    if (!allowedQuickRoots.length) {
      return { exitCode: 1, error: '定向快速扫描未发现任何垃圾根（' + roots[0] + ' 下没有匹配的 Temp/缓存/浏览器 profile 目录，或均被保留/安全规则否决）' };
    }
    const isDrive = /^[A-Za-z]:[\\/]?$/.test(roots[0]);
    quickInfo = {
      inputRoot: roots[0],
      drive: isDrive ? roots[0].slice(0, 2).toUpperCase() : null,
      profiles: qr.profiles,
      rootsFound: allowedQuickRoots.length,
      rootsFiltered: qr.roots.length - allowedQuickRoots.length,
      browserProfilesTruncated: qr.browserProfilesTruncated || 0,
      truncated: !!qr.truncated,
      note: qr.note,
    };
    roots = allowedQuickRoots;
    safetyCtx = null;
  }
  // ---- 阶段 0（v0.7.3）：MFT 预扫，先给用户一个"概览" ----
  // 具体逻辑抽在 runMftPrepass() 里：这段有 5 个分支（开关/异常/成功/失败/降级原因），
  // 留在 main() 里会把主流程的圈复杂度从 103 推到 117（棱镜实测）。main() 应该只表达
  // "先预扫 → 再遍历 → 落盘"这条主线。
  const prepass = runMftPrepass();
  // 与 walk 的取消走同一条出口：MFT 阶段收到取消后不能继续遍历，
  // 但要返回 status=cancelled 的部分报告（exitCode 3），不是抛异常退出 2。
  if (prepass.cancelled) cancelled = true;
  const mftOverview = prepass.overview;
  const mftSkippedReason = prepass.reason;

  if (!cancelled) {
    for (const r of roots) {
      const segs = splitSegs(r);
      await walk(r, segs, 0, false);
      if (cancelled) break;
    }
  }
  const out = finalize();
  if (quickMode && quickInfo) {
    out.quick = true;
    out.quickScope = quickInfo;
  }
  out.elapsedMs = Date.now() - t0;
  require('./report.js').stamp(out);
  // 把 MFT 概览与"为什么没跑 MFT"如实记录到报告里：
  //   · mftOverview 让调用方知道这份概览的精度边界（98%+，不是全量）
  //   · mftSkippedReason 让"没跑"也可解释，而不是静默缺失
  if (mftOverview) out.mftOverview = mftOverview;
  else if (mftSkippedReason) out.mftSkippedReason = mftSkippedReason;
  if (suggestMode && !cancelled) {
    try {
      await analyzeLooseDirs();
      out.suggestions = await buildSuggestions(out.junk, out.emptyDirSample, out.summary.emptyDirs);
      out.organizeCandidates = looseDirs.filter(d => d.kind === 'loose').slice(0, LOOSE_MAX).map(d => ({ path: d.path, bytes: d.bytes, modified: d.modified, cat: d.cat, suggestDst: suggestDstOf(d) }));
    } catch (e) {
      out.suggestions = [];
      out.suggestError = e && e.message ? e.message : String(e);
    }
  }
  if (progressFile) { try { fs.writeFileSync(progressFile, JSON.stringify({ done: true, files: stats.files, dirs: stats.dirs, bytes: stats.bytes }), 'utf8'); } catch (e) {} }
  // 可选：写盘前附带一次只读“问题文件”体检（--oddities）。默认关闭（额外 IO）。
  // 结果随报告进入 JSON / Markdown / 归档；walk 与 clean/organize/dedup 的决策都不读它。
  if (args.indexOf('--oddities') >= 0 && roots.length) {
    try {
      const od = require('./oddities.js').scan(roots, { maxItems: 200, maxFiles: 200000 });
      out.oddities = od.ok
        ? { counts: od.counts, scanned: od.scanned, truncated: od.truncated, timedOut: od.timedOut || undefined,
            emptyFiles: od.emptyFiles.slice(0, 20), unreadable: od.unreadable.slice(0, 20),
            brokenLinks: od.brokenLinks.slice(0, 20) }
        : { error: od.error };
    } catch (e) {
      out.oddities = { error: e && e.message ? e.message : String(e) };
    }
  }
  // G: 完整 JSON 落盘（避免超大输出经工具通道截断/损坏），stdout 只输出摘要
  let archiveInfo = null;
  if (reportFile) {
    // T2：写入溯源。报告是全局单例、每次扫描直接覆盖，若不记下生成时间与范围，
    // 用户就无法判断手里这份是不是旧的——而 clean/organize 的候选路径恰恰取自最近报告。
    // 原子写：扫描被终止/断电时保留上一份完整报告，而不是留下半截 JSON。
    try { writeFileAtomic(reportFile, JSON.stringify(out)); } catch (e) { out.reportWriteError = e && e.message ? e.message : String(e); }
    // G2: 同时生成可读 Markdown 报告（对话/文档直接渲染）
    try {
      const md = buildMarkdown(out, out.elapsedMs || 0, lang);
      const mdFile = reportFile.replace(/\.json$/i, '') + '.md';
      try { writeFileAtomic(mdFile, md); } catch (e2) { fs.writeFileSync(mdFile, md, 'utf8'); }
      out.mdFile = mdFile;
    } catch (e) { out.mdError = e && e.message ? e.message : String(e); }
    // T3：每次扫描都归档一份到报告历史（保留最近 N 份，实现 retention.reports）。
    // 归档失败**不中断扫描**——历史是附加价值，不该让主流程失败；但要如实上报，
    // 不能默默什么都没存却让人以为存了。
    try { archiveInfo = require('./report.js').archive(out); } catch (e) { archiveInfo = { ok: false, error: e && e.message ? e.message : String(e) }; }
  }
  const writeFailed = !!out.reportWriteError;
  const compact = {
    ok: !writeFailed,
    error: writeFailed ? ('报告写入失败：' + out.reportWriteError) : undefined,
    generatedAt: out.generatedAt || null,
    tool: out.tool || null,
    reportFile: reportFile || null,
    reportWriteError: out.reportWriteError || null,
    mdError: out.mdError || null,
    archiveFile: archiveInfo && archiveInfo.ok ? archiveInfo.file : null,
    archiveError: archiveInfo && !archiveInfo.ok ? archiveInfo.error : undefined,
    mdFile: out.mdFile || null,
    summary: out.summary,
    category: (out.category || []).slice(0, 20),
    extTop: (out.extTop || []).slice(0, 20),
    topDirs: (out.topDirs || []).slice(0, 30),
    topFiles: (out.topFiles || []).slice(0, 30),
    junk: (out.junk || []).slice(0, 20),
    emptyDirSample: (out.emptyDirSample || []).slice(0, 100),
    timeBuckets: out.timeBuckets || null,
    ageBuckets: out.ageBuckets || null,
    suggestions: out.suggestions || [],
    // T6：未分类 Top（占用最大的未分类扩展名），让调用方（CLI/MCP/GUI）也能显示规则缺口
    uncategorizedTop: out.uncategorizedTop || [],
    elapsedMs: out.elapsedMs,
    suggestError: out.suggestError || null,
    appZoneFiles: stats.appZoneFiles, appZoneBytes: stats.appZoneBytes,
    organizeCounts: { loose: looseDirs.filter(d => d.kind === 'loose').length, program: looseDirs.filter(d => d.kind === 'program').length },
    // v0.7.3 两阶段扫描：MFT 预扫的概览（可能为 null）与"为何没跑"。
    // 必须在 compact 白名单里显式带上——否则 CLI/MCP 拿不到，用户看不到首屏加速的效果。
    mftOverview: out.mftOverview || null,
    mftSkippedReason: out.mftSkippedReason || null,
    // v0.22：定向快速垃圾扫描标记与范围（普通扫描为 undefined）
    quick: out.quick === true || undefined,
    quickScope: out.quickScope || undefined
  };
  return {
    exitCode: writeFailed ? 1 : (cancelled ? 3 : 0),
    data: compact,
    error: writeFailed ? ('报告写入失败：' + out.reportWriteError) : undefined
  };
}

  // createEngine 的出口：run 是 main 的别名；buildMarkdown 是纯函数，供模块级导出。
  return { run: main, buildMarkdown: buildMarkdown };
}

// ---------- 入口：模块 require 与直接执行 ----------
// 每次 run 创建独立实例（实例状态见 createEngine），因此进程内可以并发调用；
// 跨进程的串行/隔离由各入口的文件锁或子进程负责。
async function run(argv) {
  return createEngine(argv).run();
}
// buildMarkdown 是纯函数：单独建实例取用，不与任何 run 共享状态。
function buildMarkdownExport(out, elapsedMs, lang) {
  return createEngine([]).buildMarkdown(out, elapsedMs, lang);
}
// 对外只导出稳定入口：run（唯一执行入口）、Markdown 渲染与规则表。
module.exports = { run, buildMarkdown: buildMarkdownExport, EXT_CAT, _paths: { uncPrefix: uncPrefix, splitSegs: splitSegs, rootPathOf: rootPathOf } };

if (require.main === module) {
  run(process.argv.slice(2)).then(res => {
    if (res && res.error) {
      process.stdout.write('\n' + JSON.stringify({ ok: false, error: res.error }));
    } else {
      process.stdout.write('\n' + JSON.stringify(res.data));
    }
    process.exit(res && res.exitCode ? res.exitCode : 0);
  }).catch(e => {
    process.stderr.write('HELPER_ERROR: ' + (e && e.stack ? e.stack : String(e)));
    process.exit(2);
  });
}
