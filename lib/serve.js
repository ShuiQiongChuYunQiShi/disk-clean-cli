'use strict';
// lib/serve.js — GUI 引擎的 HTTP 服务层（disk-clean serve --port <p> --token <t> --web <dir>）
// 复用现有 8 工具逻辑（零重写），仅包一层 JSON API + 静态前端托管。
// 安全：仅绑定 127.0.0.1；除 /api/health 外全部要求 Authorization: Bearer <token>。
// 扫描子进程复用 CLI 的 --internal-scan 机制（SEA 自我调用），进度经临时文件轮询。
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const audit = require('./audit.js');
const guard = require('./guard.js');
const organize = require('./organize.js');
const clean = require('./clean.js');
const configLib = require('./config.js');
const recyclebin = require('./recyclebin.js');
const recycleIndex = require('./recycle-index.js');
const scheduleLib = require('./schedule.js');
const dedupLib = require('./dedup.js');
const restoreLib = require('./restore.js');
const drivesLib = require('./drives.js');
const taskRunner = require('./task-runner.js');
const { fmtBytes } = require('./organize.js');

const VER = require('./version.js').VERSION;
const MAX_JOBS = 20;

// ---------- 工具 ----------
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
function ok(res, obj) { send(res, 200, Object.assign({ ok: true }, obj)); }
function bad(res, error, code, extra) {
  send(res, code || 400, Object.assign({ ok: false, error: String(error) }, extra || {}));
}

// token 比较用 sha256 摘要 + timingSafeEqual：长度不同也不提前返回，避免时序侧信道。
function tokenEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  try { return crypto.timingSafeEqual(ha, hb); } catch (e) { return false; }
}

function readBody(req, maxBytes) {
  return new Promise(function(resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function(c) {
      size += c.length;
      if (size > (maxBytes || 2 * 1024 * 1024)) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function() {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

let IS_SEA = false;
try { IS_SEA = !!(require('node:sea') && require('node:sea').isSea()); } catch (e) { IS_SEA = false; }

// 盘符容量：单一事实源在 lib/drives.js（v0.7.0 v7-9）。
// 此前这里与 lib/mcp/tools.js 各算一遍 statfsSync。
function listDrives() { return drivesLib.list() }

// ---------- 扫描任务（后台子进程 + 进度轮询） ----------
const jobs = new Map();
const STALE_SERVE_TEMP_MS = 60 * 60 * 1000;

// 启动清理（评审 P3-2）：serve 被强杀/崩溃时可能在临时目录留下进度与取消标记文件。
// 只删超过 maxAgeMs 的 dsk-gui-progress-* / dsk-gui-cancel-*，避免误删另一个并存实例的
// 活跃任务文件；正常完成的扫描在 close 时就已立即删除自己的进度文件。
function sweepStaleServeTemp(dir, maxAgeMs) {
  const base = dir || os.tmpdir();
  const maxAge = Number.isFinite(Number(maxAgeMs)) ? Math.max(0, Number(maxAgeMs)) : STALE_SERVE_TEMP_MS;
  const removed = [];
  let names;
  try { names = fs.readdirSync(base); } catch (e) {
    return { ok: false, removed: removed, error: e && e.message ? e.message : String(e) };
  }
  const now = Date.now();
  for (const name of names) {
    if (name.indexOf('dsk-gui-progress-') !== 0 && name.indexOf('dsk-gui-cancel-') !== 0) continue;
    const full = path.join(base, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile()) continue;
      if (now - st.mtimeMs < maxAge) continue;
      fs.unlinkSync(full);
      removed.push(name);
    } catch (e) { /* 已消失或不可删：下次启动再试 */ }
  }
  return { ok: true, removed: removed };
}

// 引擎实例化后（每次 run 独立上下文），这里的锁不再是为了共享引擎状态，
// 而是保护“引擎调用 + 周边非引擎读写”的整个临界区：读最近报告、读写 plan 文件、
// 读写审计记录。这些文件仍是进程内共享的，所以 serve 内的 organize/schedule 仍串行。
let engineLock = Promise.resolve();
function withEngineLock(fn) {
  const run = engineLock.then(fn, fn);
  engineLock = run.then(function () {}, function () {});
  return run;
}

function normRootKey(r) {
  return String(r || '').replace(/[\\/]+$/, '').toLowerCase();
}
function sameRoots(a, b) {
  const A = (Array.isArray(a) ? a : []).map(normRootKey).filter(Boolean).sort();
  const B = (Array.isArray(b) ? b : []).map(normRootKey).filter(Boolean).sort();
  return A.length === B.length && A.every(function (x, i) { return x === B[i]; });
}
function statFile(p) {
  try { const st = fs.statSync(p); return { exists: true, mtimeMs: st.mtimeMs, size: st.size }; }
  catch (e) { return { exists: false, mtimeMs: 0, size: 0 }; }
}

// 删除任务临时文件；失败不再静默（评审 P3-2）：记录警告并写到日志，调用方可从
// job.cleanupWarnings 读取。
function cleanupJobFiles(job) {
  if (!job) return [];
  const warnings = [];
  for (const p of [job.progressPath, job.cancelPath]) {
    if (!p) continue;
    try { fs.unlinkSync(p); } catch (e) {
      if (e && e.code === 'ENOENT') continue;
      const msg = '清理临时文件失败：' + p + '（' + (e && e.message ? e.message : String(e)) + '）';
      warnings.push(msg);
      try { console.error('[serve] ' + msg); } catch (e2) { /* ignore */ }
    }
  }
  if (warnings.length) job.cleanupWarnings = (job.cleanupWarnings || []).concat(warnings);
  return warnings;
}

// 校验本次扫描是否真的写出了属于它的新报告（评审 P2-4）：
//   · 报告文件指纹与扫描开始前相同 → 仍是上一次的旧报告（失败/未写盘），不能当成这次结果；
//   · 报告 summary.roots 与本次任务 roots 不一致 → 串号（外部/并发写入），同样拒绝；
//   · JSON 不可解析 → 拒绝。
function verifyJobReport(job) {
  const after = statFile(job.reportPath);
  if (!after.exists) return { ok: false, reason: '报告文件不存在' };
  const before = job.reportBaseline;
  if (before && before.exists && after.mtimeMs === before.mtimeMs && after.size === before.size) {
    return { ok: false, reason: '报告文件未被本次扫描更新（仍是上一次的旧报告）' };
  }
  const rep = audit.readJson(job.reportPath);
  if (!rep || typeof rep !== 'object') return { ok: false, reason: '报告文件无法解析' };
  const repRoots = rep.summary && Array.isArray(rep.summary.roots) ? rep.summary.roots : [];
  if (!sameRoots(repRoots, job.roots)) {
    return { ok: false, reason: '报告扫描范围与本次任务不一致' };
  }
  return { ok: true, stat: after };
}

// 进度文件只在运行中读盘；完成时最后一次内容已保存在 job.progressFinal 并立刻删除文件。
function readProgress(job) {
  try {
    const raw = fs.readFileSync(job.progressPath, 'utf8');
    const p = JSON.parse(raw);
    return p;
  } catch (e) { return null; }
}

function spawnScanJob(body) {
  // 单飞（评审 P2-4）：报告是全局单例，并发扫描会互相覆盖，status 无法分辨报告属于哪次
  // 任务。同一时间只允许一个未完成的扫描任务；其余请求 409 并告知正在运行的 jobId。
  for (const existing of jobs.values()) {
    if (!existing.done) {
      return { error: '已有扫描任务进行中：' + existing.id + '（请等待完成或先取消）', status: 409, runningJobId: existing.id };
    }
  }
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const roots = (Array.isArray(body.roots) && body.roots.length ? body.roots : listDrives().map(function(d) { return d.drive }))
    .map(function (r) { return drivesLib.normalizeRoot(r); }).filter(Boolean);
  if (!roots.length) return { error: '未指定扫描根目录，且未发现本地盘' };
  // R4（v0.26.0）：快扫只支持单根（与 engine-core --quick 一致）；多根快扫语义不清，直接 400。
  if (body.quick === true && roots.length !== 1) {
    return { error: '快扫（--quick）需要恰好一个扫描根目录（当前 ' + roots.length + ' 个）', status: 400 };
  }
  // report 只能落在状态目录内：带 token 的请求不能借 /api/scan 覆盖任意用户可写文件
  //（旧实现直接使用 body.report 写 JSON+md）。
  let reportPath = audit.reportFile();
  if (body.report) {
    const rp = path.resolve(String(body.report));
    const base = path.resolve(audit.dskDir());
    const rel = path.relative(base, rp);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { error: 'report 路径必须位于状态目录内：' + base };
    }
    reportPath = rp;
  }
  const progressPath = path.join(os.tmpdir(), 'dsk-gui-progress-' + id + '.json');
  const cancelPath = path.join(os.tmpdir(), 'dsk-gui-cancel-' + id + '.flag');
  const argv = ['--roots-json', JSON.stringify(roots), '--suggest', '--report', reportPath,
    '--progress', progressPath, '--cancel-file', cancelPath];
  if (Array.isArray(body.exclude) && body.exclude.length) argv.push('--exclude', body.exclude.join(';'));
  if (body.lang) argv.push('--lang', body.lang);
  if (body.mft === false) argv.push('--no-mft');
  // R4（v0.26.0）：定向快速垃圾扫描（只查常见缓存根，不覆盖全盘）。
  if (body.quick === true) argv.push('--quick');
  // 可选：扫描后附带只读“问题文件”体检（结果写进报告）。
  if (body.oddities === true) argv.push('--oddities');
  // 非 SEA 固定指向仓库 CLI 入口：旧实现用 process.argv[1]，在测试套件里进程内启动
  // serve 时会变成“用测试脚本自己作为 --internal-scan 入口”。
  const self = IS_SEA ? ['--internal-scan'] : [path.join(__dirname, '..', 'bin', 'disk-clean.js'), '--internal-scan'];
  let proc = null;
  try {
    proc = spawn(process.execPath, self.concat(argv), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return { error: '无法启动扫描进程: ' + e.message };
  }
  const job = {
    id: id,
    proc: proc,
    roots: roots,
    reportPath: reportPath,
    reportBaseline: statFile(reportPath),
    reportFinal: null,
    reportFresh: false,
    reportMismatch: null,
    progressPath: progressPath,
    cancelPath: cancelPath,
    progressFinal: null,
    cancelRequested: false,
    cleanupWarnings: [],
    stdoutTail: '',
    stderr: '',
    done: false,
    error: null,
    exitCode: null,
    cancelled: false,
    startedAt: new Date().toISOString()
  };
  // 引擎失败时把 JSON 错误写到 stdout（--internal-scan 包装器）；旧实现只读 stderr，
  // 导致 GUI 永远只看到“扫描失败 (exit 1)”。这里保留 stdout 尾部用于解析。
  proc.stdout.on('data', function (d) { job.stdoutTail = (job.stdoutTail + d.toString('utf8')).slice(-65536); });
  proc.stderr.on('data', function (d) { job.stderr = (job.stderr + d.toString('utf8')).slice(-65536); });
  proc.on('error', function (e) {
    job.done = true; job.error = '扫描进程启动失败: ' + e.message;
    cleanupJobFiles(job);
  });
  proc.on('close', function (code) {
    if (job.done) return; // proc.on('error') 已处理启动失败并清理
    job.exitCode = code;
    job.done = true;
    // 完成即把进度读进内存并删除临时文件（评审 P3-2）：旧实现保留 progress 直到 20 个任务
    // 淘汰或进程退出，临时目录里会堆积残留。
    if (job.progressFinal === null) job.progressFinal = readProgress(job);
    if (code === 3) {
      // 协作式取消：子进程已写出 status=cancelled 的部分报告
      job.cancelled = true;
    } else if (job.cancelRequested && code !== 0) {
      // 取消后兜底 kill（未及写部分报告，exit code 非 3/0）：仍按取消报告，不当成扫描失败
      job.cancelled = true;
    } else if (code !== 0) {
      let err = job.stderr.trim();
      const lastLine = job.stdoutTail.trim().split('\n').pop();
      try { const j = JSON.parse(lastLine); if (j && j.error) err = j.error; } catch (e) { /* ignore */ }
      job.error = err || ('扫描失败 (exit ' + code + ')');
    }
    if (code === 0 || code === 3) {
      const checked = verifyJobReport(job);
      if (checked.ok) {
        job.reportFresh = true;
        job.reportFinal = checked.stat;
      } else {
        job.reportMismatch = checked.reason;
        // 成功退出却拿不到属于本次任务的报告：不能静默返回旧报告，必须让调用方知道。
        if (code === 0) job.error = job.error || ('扫描完成但报告校验失败：' + checked.reason);
      }
    }
    cleanupJobFiles(job);
  });
  jobs.set(id, job);
  // 防止无限增长：只淘汰已完成的最旧任务；运行中的任务不能删记录（否则无法查询/取消）
  if (jobs.size > MAX_JOBS) {
    for (const entry of jobs) {
      if (entry[1].done) { jobs.delete(entry[0]); break; }
    }
  }
  return { jobId: id, roots: roots };
}

// 清理候选提取已统一到 lib/clean.js（pathsFromReport）：
// 此前 serve 自留一份 TEMP_RE 与上限 200，与 CLI/MCP 逐渐分叉。
function extractCleanPaths(type, rep) { return clean.pathsFromReport(type, rep); }

// ---------- 各 API 实现 ----------
const healthCache = { ts: 0, result: null };

// ---- T11：管理员权限 ----
// GUI 安装包已从 requireAdministrator 改为 asInvoker（不再每次启动弹 UAC），
// 于是"哪些功能需要管理员"必须由**服务层**明确说出来，否则用户只会看到一句
// 来自底层的晦涩失败，而不知道该怎么办。
//
// 进程权限在生命周期内不会变化 —— 探测与缓存统一收在 lib/win.js（单一事实源）。
// 此前 serve / CLI doctor / MFT 预扫各写一份，任一份判错就会出现
// "GUI 说需要管理员、CLI 说不需要"这类互相矛盾的提示。
const isAdmin = require('./win.js').isAdmin;
const ADMIN_HINT =
  '该功能需要管理员权限：MFT 直读、SMART 健康检查、配额分析都要读底层卷信息。' +
  '解决办法：关闭窗口，右键 disk-clean → 「以管理员身份运行」，然后重试。' +
  '（常规扫描、清理、整理、重复文件检测都不需要管理员，照常可用。）';

// ---------- API 处理器（v0.7.3 拆分自 handleApi） ----------
//
// 重构背景：handleApi 原本是 324 行 / 圈复杂度 163 的单体 if 链（acorn 实测全仓最高）。
// 它是 GUI 的唯一后端入口，同时是安全边界（直接调 clean / organize / dedup / recyclebin
// 等破坏性模块），复杂度越高越难确认每个分支都过了 guard 校验。
//
// 拆分原则是**行为零变更**：
//   · 每个 handler 是原 if 块的**原样搬运**，连 ok(res,...)/bad(res,...) 的调用形式都不变；
//   · 分发条件（pathname 相等 / body 存在）与先后顺序保持不变，首个匹配者仍与原来一致；
//   · 前后形状由 test/serve-routes-golden.js 比对（10 条只读路由的 status + 响应字段名）。
//
// 拆完后新增端点 = 往 ROUTES 加一行，不必再往 300 行 if 链里找插入位置。

// GET /api/health
function apiHealth(res) {
  return ok(res, { version: VER, service: 'disk-clean' });
}

// GET /api/tasks/active — 当前在途的引擎子任务（只读/写操作）。
// 用途：GUI 关窗前判断是否还有不可硬杀的 mutating 任务（clean/organize/dedup），
// 等它们自然完成再终止引擎，而不是把写到一半的进程树直接杀掉。
function apiTasksActive(res) {
  const active = taskRunner.activeCount();
  const mutating = taskRunner.activeMutatingCount();
  return ok(res, { active: active, mutating: mutating, readOnly: active - mutating });
}

// GET /api/drives
function apiDrives(res) {
  return ok(res, { drives: listDrives() });
}

// POST /api/scan → 启动后台扫描
function apiScan(res, body) {
  const r = spawnScanJob(body);
  if (r.error) {
    const extra = r.runningJobId ? { runningJobId: r.runningJobId } : null;
    return bad(res, r.error, r.status || 400, extra);
  }
  return ok(res, r);
}

// GET /api/scan/status?job=<id>
function apiScanStatus(res, body, qs) {
  const id = qs && qs.get('job');
  const job = jobs.get(id);
  if (!job) return bad(res, '未知扫描任务: ' + id, 404);
  const p = job.done ? job.progressFinal : readProgress(job);
  if (!job.done) return ok(res, { done: false, progress: p || null, startedAt: job.startedAt, roots: job.roots });
  // 只返回本次任务产出且仍未被后续扫描覆盖的报告（评审 P2-4）：
  // 失败/取消无部分报告 → report:null，绝不回落到上一次的旧报告。
  let rep = null;
  let reportOverwritten = false;
  if (job.reportFresh) {
    const cur = statFile(job.reportPath);
    if (job.reportFinal && cur.exists && cur.mtimeMs === job.reportFinal.mtimeMs && cur.size === job.reportFinal.size) {
      rep = audit.readJson(job.reportPath);
    } else {
      reportOverwritten = true;
    }
  }
  return ok(res, {
    done: true,
    cancelled: !!job.cancelled,
    error: job.error,
    report: rep || null,
    // T2：GUI 也要能看到报告的出处（生成时间 + 范围），否则界面上分不出新旧
    provenance: rep ? require('./report.js').describe(rep) : null,
    // P1-2：可执行摘要与 /api/report 同一派生函数、随扫描完成响应一起下发（前端不重算）。
    execSummary: rep ? require('./report.js').executiveSummary(rep) : null,
    reportFresh: !!rep,
    reportOverwritten: reportOverwritten || undefined,
    reportMismatch: job.reportMismatch || undefined,
    roots: job.roots,
    progress: p || null,
    startedAt: job.startedAt
  });
}

// POST /api/scan/cancel {job} — 协作式取消：写取消标记文件，引擎在目录边界/ MFT 分块
// 检查后产出 status=cancelled 的部分报告并以 exit 3 退出（Windows 下 kill 是硬杀，
// 不会产生 partial 报告）。若 10 秒内仍未结束再兜底 kill 进程。
function apiScanCancel(res, body) {
  const job = jobs.get(body.job);
  if (!job) return bad(res, '未知扫描任务: ' + body.job, 404);
  if (job.done) return ok(res, { cancelled: false, note: '任务已完成' });
  job.cancelRequested = true;
  try {
    fs.writeFileSync(job.cancelPath, 'cancel', 'utf8');
  } catch (e) {
    try { job.proc.kill(); } catch (e2) { return bad(res, e2.message); }
  }
  const t = setTimeout(function () {
    if (!job.done) { try { job.proc.kill(); } catch (e) { /* ignore */ } }
  }, 10000);
  if (t.unref) t.unref();
  return ok(res, { cancelled: true, note: '已请求取消；当前目录处理完后返回部分结果' });
}

// GET /api/report — 最近一次报告
function apiReport(res) {
  const rep = audit.readJson(audit.reportFile());
  if (!rep) return bad(res, '尚无扫描报告（请先运行一次扫描）', 404);
  const reportLib = require('./report.js');
  // execSummary 由服务端统一派生（与 CLI/Markdown/HTML 同一个函数），前端只展示。
  return ok(res, { report: rep, provenance: reportLib.describe(rep), execSummary: reportLib.executiveSummary(rep) });
}

// GET /api/reports — 报告历史（补能力矩阵 §3 第 1 项：CLI 有 `report --history`、
// MCP 有 `section=history`，而 GUI 此前连端点都没有）。
//   ?file=<name>  取某一份归档的完整内容（读取端透明解压）
//   无参          返回归档清单（不逐个解压：真实整盘报告可能几十 MB，列表不值这个代价）
function apiReports(res, body, qs) {
  const reportLib = require('./report.js');
  const want = qs.get('file');
  if (want) {
    // 只接受历史目录内的**文件名**。报告名来自 HTTP 查询串，直接用会形成
    // 目录穿越（`../` 能读到任意 .json/.gz）。basename + 父目录比对两道一起上。
    const safe = path.basename(String(want));
    const full = path.join(audit.reportsDir(), safe);
    if (safe !== String(want) || path.dirname(full) !== audit.reportsDir() ||
        !/\.json(\.gz)?$/i.test(safe)) {
      return bad(res, '非法的报告文件名', 400);
    }
    const rep = audit.readJson(full);
    if (!rep) return bad(res, '无法读取该归档：' + safe, 404);
    return ok(res, { report: rep, provenance: reportLib.describe(rep), execSummary: reportLib.executiveSummary(rep), name: safe });
  }
  return ok(res, { items: reportLib.listArchives().slice(0, 50), dir: audit.reportsDir() });
}

// ---------- 写通道预览绑定（R1，v0.24.0） ----------
// HTTP 写操作必须两段式：先 dry-run 预览，服务端登记一份计划并签发一次性 planId；
// 真正执行时必须回传该 planId，且只按服务端登记的参数/内容执行（忽略或拒绝调用方重造的 payload）。
// 旧实现每次请求各自重算计划：任何拿到 token 的客户端跳过预览也能直接执行清理/整理/回滚。
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEWS = 200;
const previews = new Map(); // planId -> { kind, data, expiresAt }

function previewTtlMs() {
  const v = Number(process.env.DSK_PREVIEW_TTL_MS);
  return Number.isFinite(v) && v > 0 ? v : PREVIEW_TTL_MS;
}
function prunePreviews(now) {
  for (const entry of previews) {
    if (entry[1].expiresAt <= now) previews.delete(entry[0]);
  }
}
function issuePreview(kind, data) {
  const now = Date.now();
  prunePreviews(now);
  const id = 'pv-' + crypto.randomBytes(12).toString('hex');
  previews.set(id, { kind: kind, data: data, expiresAt: now + previewTtlMs() });
  while (previews.size > MAX_PREVIEWS) {
    const oldest = previews.keys().next().value;
    if (oldest === undefined) break;
    previews.delete(oldest);
  }
  return id;
}
function consumePreview(planId, kind) {
  if (typeof planId !== 'string' || !planId) {
    return { error: '缺少 planId：请先 dry-run 预览，再用预览返回的 planId 执行' };
  }
  const entry = previews.get(planId);
  if (!entry || entry.kind !== kind) {
    return { error: '无效的 planId：请重新预览' };
  }
  previews.delete(planId); // 一次性：无论后续校验是否通过都不能复用
  if (Date.now() > entry.expiresAt) {
    return { error: 'planId 已过期：请重新预览' };
  }
  return { entry: entry };
}

// POST /api/clean {type, paths, dryRun} — dryRun 默认 true；true 时为预览
async function apiClean(res, body) {
  const dryRun = body.dryRun !== false; // 默认预览
  let type = body.type;
  let olderThan = (body.olderThan !== undefined && body.olderThan !== null && body.olderThan !== '') ? String(body.olderThan) : null;
  let cursor = (body.cursor !== undefined && body.cursor !== null && body.cursor !== '') ? String(body.cursor) : null;
  // R1：执行必须绑定预览签发的一次性 planId，并按服务端登记的预览参数执行（不信任 body 里的 type/paths/olderThan/cursor）。
  let bound = null;
  if (!dryRun) {
    const hit = consumePreview(body.planId, 'clean');
    if (hit.error) return bad(res, hit.error);
    bound = hit.entry.data;
    if (body.type && body.type !== bound.type) return bad(res, 'planId 与清理类型不匹配：请重新预览');
    type = bound.type;
    olderThan = bound.olderThan || null;
    cursor = bound.cursor || null;
  }
  const ageOpts = {};
  if (olderThan !== null) ageOpts.olderThan = olderThan;
  if (cursor !== null) ageOpts.cursor = cursor;
  if (bound && typeof bound.cutoffMs === 'number') ageOpts.cutoffMs = bound.cutoffMs;
  const hasAgeOpts = Object.keys(ageOpts).length > 0;
  const rep = audit.readJson(audit.reportFile());
  // 清空回收站不需要报告（clean.validate 也不依赖它）。
  if (!rep && type !== 'recycle-bin') return bad(res, '未找到扫描报告（请先运行 scan）');
  // B 整改：GUI 一键清理传空 paths 仅在 dry-run 预览时允许从最近报告提取候选；
  // 真正执行（dryRun:false）只能执行预览时登记的原输入（bound.origPaths），禁止从最新报告重选。
  let paths = Array.isArray(body.paths) ? body.paths : [];
  if (bound) {
    paths = Array.isArray(bound.origPaths) ? bound.origPaths : [];
    if (type === 'recycle-bin' && Array.isArray(body.paths) && body.paths.length > 0) {
      return bad(res, 'recycle-bin 不接受 paths：清空回收站针对整个回收站');
    }
  } else if (type !== 'recycle-bin') {
    if (paths.length === 0 && dryRun) {
      paths = extractCleanPaths(type, rep);
      if (type !== 'duplicates' && paths.length === 0) {
        return bad(res, '未从报告中提取到 ' + type + ' 候选路径，请先扫描或显式传入路径');
      }
    } else if (paths.length === 0) {
      return bad(res, '执行请求缺少 paths：不能用空数组重新从报告选取，请先预览并原样传回候选路径');
    }
  } else if (!dryRun && Array.isArray(body.paths) && body.paths.length > 0) {
    return bad(res, 'recycle-bin 不接受 paths：清空回收站针对整个回收站');
  }
  // v0.19：validate 产出清理计划（含 cutoffMs / 排序候选 / 每批 500 项 / nextCursor / 对象身份）。
  const v = clean.validate(type, paths, rep, hasAgeOpts ? ageOpts : undefined);
  if (!v.ok) return bad(res, v.error);
  // R1：执行时重算的计划指纹必须与预览时一致（文件/报告/回收站在两次请求间变化 → 拒绝）。
  if (bound && (!v.planId || v.planId !== bound.planId)) {
    return bad(res, '清理计划自预览后已变化（文件或报告可能被修改），请重新预览并确认');
  }
  // B 整改保留：非回收站执行必须原样回传预览返回的候选 paths（空数组重选被拒）。
  if (bound && type !== 'recycle-bin') {
    const given = Array.isArray(body.paths) ? body.paths : [];
    if (given.length === 0) {
      return bad(res, '执行请求缺少 paths：不能用空数组重新从报告选取，请先预览并原样传回候选路径');
    }
    const expect = Array.isArray(v.paths) ? v.paths : [];
    const gset = new Set(given.map(function (x) { return String(x).toLowerCase(); }));
    const eset = new Set(expect.map(function (x) { return String(x).toLowerCase(); }));
    if (gset.size !== eset.size || expect.some(function (p) { return !gset.has(String(p).toLowerCase()); })) {
      return bad(res, '执行请求的 paths 与预览返回的候选不一致：请重新预览');
    }
  }
  let restorePointWarning = null;
  if (body.restorePoint && !dryRun) {
    const rp = restoreLib.create('disk-clean GUI clean ' + type);
    // 与 CLI 一致：还原点是附加保护，创建失败时给出明确警告而不是把清理卡死
    if (!rp.ok) restorePointWarning = rp.message;
  }
  // R3：清理执行（含预览）放子进程，事件循环保持响应；mutating 任务不可硬杀。
  const taskArgs = { type: type, paths: v.paths, dryRun: dryRun, olderThan: olderThan || undefined, reportPath: audit.reportFile() };
  if (typeof v.cutoffMs === 'number') taskArgs.cutoffMs = v.cutoffMs;
  if (cursor !== null) taskArgs.cursor = cursor;
  if (v.planId) { taskArgs.expectedPlanId = v.planId; taskArgs.inputPaths = type === 'recycle-bin' ? [] : paths; }
  const r = await taskRunner.runTask('clean', taskArgs);
  // R9（v0.31.0）：共享收据字段单源（lib/clean.js resultReceipt），不再在此手抄字段映射。
  const resultFields = clean.resultReceipt(r, v.planId);
  if (!r || (!r.ok && !r.partial)) {
    return bad(res, (r && r.error) || '清理失败', 400, { result: r || null, ...resultFields });
  }
  if (r.partial) {
    return bad(res, (r && r.error) || '部分完成：存在未处理项，请核对失败对象后重新预览', 409, {
      partial: true, dryRun: false, executed: r.executed, total: r.total,
      note: r.note, failedPaths: r.failedPaths, retryPaths: r.retryPaths,
      result: r, ...resultFields, restorePointWarning: restorePointWarning,
    });
  }
  if (r.recoveryUnverified) {
    return bad(res, '清理已执行，但无法确认已移入回收站（可能已永久删除）：' + (r.note || ''), 409, {
      partial: true, dryRun: false, recoveryUnverified: true, executed: r.executed, total: r.total,
      note: r.note, result: r, ...resultFields, restorePointWarning: restorePointWarning,
    });
  }
  const previewPlanId = dryRun ? issuePreview('clean', {
    type: type,
    origPaths: type === 'recycle-bin' ? [] : paths,
    olderThan: v.olderThan || null,
    cursor: v.cursor || cursor,
    cutoffMs: (typeof v.cutoffMs === 'number') ? v.cutoffMs : null,
    planId: v.planId,
  }) : null;
  return ok(res, {
    dryRun: !!r.dryRun,
    note: dryRun ? clean.planDryRunNote(v) : r.note,
    estBytes: dryRun ? v.estBytes : (typeof r.estBytes === 'number' ? r.estBytes : v.estBytes),
    itemCount: r.itemCount, irreversible: !!r.irreversible,
    // 原路径逻辑大小减少量（只统计确实已不在原路径的项），与 estBytes 并列展示。
    freedBytes: typeof r.freedBytes === 'number' ? r.freedBytes : undefined,
    partial: !!r.partial, executed: r.executed, total: r.total,
    noop: r.noop,
    // 预览实际会处理的路径（顶层，便于前端把同一计划原样带回执行）。
    paths: Array.isArray(r.paths) ? r.paths : undefined,
    // v0.19 续跑：候选超过单批 500 项时返回 nextCursor / remaining / truncated / totalCount。
    truncated: !!v.truncated,
    nextCursor: v.nextCursor || undefined,
    remaining: v.remaining || 0,
    totalCount: v.totalCount || undefined,
    estPartial: !!v.estPartial,
    cursor: cursor || undefined,
    restorePointWarning: restorePointWarning,
    ...resultFields,
    // R1：预览返回一次性 planId（执行必须回传）；planDigest 是确定性计划指纹，便于核对同一计划。
    planId: previewPlanId || resultFields.planId,
    planDigest: v.planId || undefined,
    result: r
  });
}

// POST /api/organize {cmd: plan|apply|rollback, ...}
async function apiOrganize(res, body) {
  const cmd = body.cmd;
  if (cmd === 'plan') {
    const r = await organize.plan({ includeProgram: !!body.includeProgram, reportFile: audit.reportFile() });
    if (!r.ok) return bad(res, r.error);
    audit.writeJson(audit.planFile(), r.items);
    return ok(res, { items: r.items, note: r.note });
  }
  if (cmd === 'apply') {
    const dryRun = body.dryRun !== false;
    const rep = audit.readJson(audit.reportFile());
    const roots = rep && Array.isArray(rep.summary.roots) ? rep.summary.roots : [];
    let items = null;
    let bound = null;
    if (dryRun) {
      items = Array.isArray(body.items) && body.items.length ? body.items : audit.readJson(audit.planFile());
      if (!Array.isArray(items) || items.length === 0) return bad(res, '缺少整理计划（先运行 organize plan）');
    } else {
      // R1：执行必须回传 apply 预览签发的一次性 planId，并只执行服务端登记的 items/roots。
      const hit = consumePreview(body.planId, 'organize-apply');
      if (hit.error) return bad(res, hit.error);
      bound = hit.entry.data;
      if (Array.isArray(body.items) && body.items.length && JSON.stringify(body.items) !== JSON.stringify(bound.items)) {
        return bad(res, 'items 与预览时登记的计划不一致：请重新预览');
      }
      items = bound.items;
    }
    let restorePointWarning = null;
    if (body.restorePoint && !dryRun) {
      const rp = restoreLib.create('disk-clean GUI organize apply');
      if (!rp.ok) restorePointWarning = rp.message;
    }
    const r = dryRun
      ? await withEngineLock(function () { return organize.apply(items, { roots: roots, dryRun: true }); })
      : await taskRunner.runTask('organizeApply', { items: items, roots: bound.roots });
    if (!r.ok) return bad(res, r.error);
    const out = { dryRun: !!r.dryRun, note: r.note, failed: r.failed || [], partial: !!r.partial, restorePointWarning: restorePointWarning };
    if (dryRun) {
      out.itemCount = items.length;
      out.planId = issuePreview('organize-apply', { items: items, roots: roots });
    } else {
      out.planId = body.planId;
    }
    return ok(res, out);
  }
  if (cmd === 'rollback') {
    const dryRun = body.dryRun !== false;
    let boundBatch = null;
    if (!dryRun) {
      const hit = consumePreview(body.planId, 'organize-rollback');
      if (hit.error) return bad(res, hit.error);
      boundBatch = hit.entry.data.batch;
    }
    const r = dryRun
      ? await withEngineLock(function () { return organize.rollback({ dryRun: true }); })
      : await taskRunner.runTask('organizeRollback', { expectBatch: boundBatch });
    if (!r.ok) return bad(res, r.error);
    const out = { dryRun: !!r.dryRun, note: r.note, failed: r.failed || [], partial: !!r.partial };
    if (r.mapWarning) out.mapWarning = r.mapWarning;
    if (dryRun) {
      out.batch = r.batch || null;
      out.planId = issuePreview('organize-rollback', { batch: r.batch || null });
    } else {
      out.planId = body.planId;
    }
    return ok(res, out);
  }
  return bad(res, 'organize cmd: plan | apply | rollback');
}

// GET /api/audit
function apiAudit(res) {
  return ok(res, { entries: audit.readAudit() });
}

// GET /api/health-check（SMART/SSD；服务端缓存 TTL 30s，?force=1 绕过）
// T-03：health.check() 内部同步 PowerShell（最长 60s）必须放子进程，避免阻塞事件循环。
async function apiHealthCheck(res, body, qs) {
  if (!isAdmin()) return bad(res, ADMIN_HINT, 403);
  const force = qs.get('force') === '1';
  if (!force && healthCache.result && (Date.now() - healthCache.ts) < 30 * 1000) {
    return ok(res, healthCache.result);
  }
  const r = await taskRunner.runTask('healthCheck', {});
  if (!r || !r.ok) return bad(res, (r && r.error) || '健康检查失败');
  healthCache.result = { disks: r.disks, trend: r.trend || null, file: r.file };
  healthCache.ts = Date.now();
  return ok(res, healthCache.result);
}

// POST /api/mftscan {drive, refresh}
// T-03：MFT 全盘解析是同步循环，放子进程执行；响应形状与旧实现一致（新增 cache 字段）。
async function apiMftscan(res, body) {
  if (!isAdmin()) return bad(res, ADMIN_HINT, 403);
  const drive = /^[a-zA-Z]:/.test(body.drive || '') ? body.drive : 'D:';
  const d = /^([a-zA-Z]):/.exec(drive);
  if (!d) return bad(res, '无效盘符: ' + drive);
  const r = await taskRunner.runTask('mftscan', { drive: d[1].toUpperCase() + ':', refresh: body.refresh === true });
  if (!r || !r.ok) return bad(res, ((r && r.error) || 'MFT 扫描失败') + '（需要管理员权限且为 NTFS 卷）');
  return ok(res, { summary: r.summary, category: r.category, topDirs: r.topDirs, elapsedMs: r.elapsedMs, cache: r.cache || null,
    runlistTruncated: r.runlistTruncated === true ? true : undefined,
    warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined });
}

// POST /api/dedup {roots, minBytes, hardlink, dryRun, rollback}
async function apiDedup(res, body) {
  const appendDedupAudit = function (action, paths, executed, result, extra) {
    audit.appendAudit(Object.assign({
      ts: new Date().toISOString(), type: 'dedup', action: action,
      paths: paths.slice(0, 200), executed: executed, result: result
    }, extra || {}));
  };
  if (body.rollback) {
    const dryRun = body.dryRun !== false; // 默认预览（R1：回滚必须先预览再执行）
    let bound = null;
    if (!dryRun) {
      const hit = consumePreview(body.planId, 'dedup-rollback');
      if (hit.error) return bad(res, hit.error);
      bound = hit.entry.data;
    }
    // 统一读单一 map（评审 A6）：旧实现只读 map.merged，读不到 MCP 侧写的 entries
    const map = dedupLib.readDedupMap();
    const entries = map.entries.filter(function(e) { return e && e.victim && fs.existsSync(e.victim); });
    if (!entries.length) return bad(res, '没有可回滚的硬链接记录');
    const entriesSig = JSON.stringify(entries);
    if (dryRun) {
      return ok(res, {
        dryRun: true, wouldRestore: entries.length,
        note: '（dry-run 预览）将还原 ' + entries.length + ' 个硬链接项',
        planId: issuePreview('dedup-rollback', { sig: entriesSig }),
      });
    }
    if (entriesSig !== bound.sig) {
      return bad(res, '可回滚的硬链接记录自预览后已变化，请重新预览并确认');
    }
    // R3：硬链接回滚放子进程（不可硬杀）；dedup-map 的移除仍在父进程锁内完成。
    const tr = await taskRunner.runTask('dedupRollback', { entries: entries });
    if (!tr || !tr.ok) return bad(res, (tr && tr.error) || '回滚失败');
    const restored = tr.restored, failed = tr.failed;
    const failedList = tr.failedList || [];
    const okSet = new Set(tr.okPaths || []);
    const rem = dedupLib.removeDedupEntries(function (e) { return okSet.has(String(e.victim).toLowerCase()); });
    appendDedupAudit('rollback', tr.paths || [], restored, failed ? 'partial' : 'ok',
      { failed: failedList.slice(0, 20) });
    const out = { restored: restored, failed: failed, failedList: failedList.slice(0, 20), planId: body.planId };
    if (!rem.ok) out.mapWarning = '回滚记录更新失败：' + rem.error;
    return ok(res, out);
  }
  // R1（v0.40.0）：硬链接合并也必须两段式——dry-run 预览签发一次性 planId（登记 roots 与
  // 选中的重复组签名），dryRun:false 必须带 planId 并只按登记的组执行。
  const hardlinkMode = !!body.hardlink;
  const dryRun = body.dryRun !== false;
  let bound = null;
  if (hardlinkMode && !dryRun) {
    const hit = consumePreview(body.planId, 'dedup-hardlink');
    if (hit.error) return bad(res, hit.error);
    bound = hit.entry.data;
  }
  let roots, minBytes;
  if (bound) {
    roots = Array.isArray(bound.roots) ? bound.roots.slice() : [];
    minBytes = bound.minBytes || undefined;
  } else {
    // roots 缺省时复用最近一次主页扫描的范围（报告 summary.roots），绝不静默回退全盘；
    // 无报告则要求调用方显式传入（避免对用户未看过的盘执行哈希/硬链接操作）。
    roots = Array.isArray(body.roots) && body.roots.length ? body.roots : null;
    if (!roots) {
      const rep = audit.readJson(audit.reportFile());
      const rp = rep && Array.isArray(rep.summary.roots) ? rep.summary.roots : [];
      if (rp.length) roots = rp;
    }
    if (!roots || roots.length === 0) return bad(res, '未指定扫描范围：请先执行主页扫描或显式传入 roots');
    roots = roots.map(function (r) { return drivesLib.normalizeRoot(r); }).filter(Boolean);
    minBytes = body.minBytes || undefined;
  }
  // T-03：查重扫描阶段（只读、CPU/IO 重）放子进程；hardlink/rollback 仍在主进程执行。
  const r = await taskRunner.runTask('dedupScan', { roots: roots, minBytes: minBytes });
  if (!r || !r.ok) return bad(res, (r && r.error) || '去重扫描失败');
  const skippedRoots = (r.skippedRoots && r.skippedRoots.length) ? r.skippedRoots : undefined;
  if (!body.hardlink) {
    return ok(res, { groups: r.groups, scannedFiles: r.scannedFiles, totalDupBytes: r.totalDupBytes,
      totalSaveBytes: r.totalSaveBytes, crossVolumeGroups: r.crossVolumeGroups,
      crossVolumeBytes: r.crossVolumeBytes, sameVolumeSaveBytes: r.sameVolumeSaveBytes,
      // 移盘预览（只读建议）：按目标盘汇总，前端只展示不计算。
      crossVolumePlan: require('./dedup.js').crossVolumePlan(r.groups || []),
      elapsedMs: r.elapsedMs, skippedRoots: skippedRoots });
  }
  // 可选：只处理指定组。必须是本次服务端 scan 结果中已有的组（按文件路径集合精确匹配），
  // 绝不允许调用方自造 groups 绕过扫描/校验。旧实现忽略 body.groups 并重扫全部。
  const sig = function (g) {
    return (g && Array.isArray(g.files) ? g.files.map(function (f) { return String(f && f.path || f).toLowerCase(); }).sort().join('|') : '');
  };
  let groupsToUse = r.groups;
  if (bound) {
    // R1（v0.40.0）：执行只按预览登记的组签名匹配（忽略 body.groups）；组内容变化即拒绝。
    const bySig = new Map();
    for (const g of r.groups) bySig.set(sig(g), g);
    const picked = [];
    const seen = new Set();
    for (const s of (bound.groupSigs || [])) {
      const hit = bySig.get(s);
      if (!hit) return bad(res, '预览登记的重复组已变化，请重新扫描并预览');
      if (!seen.has(s)) { seen.add(s); picked.push(hit); }
    }
    groupsToUse = picked;
  } else if (Array.isArray(body.groups) && body.groups.length) {
    const bySig = new Map();
    for (const g of r.groups) bySig.set(sig(g), g);
    const picked = [];
    const seen = new Set();
    for (const g of body.groups) {
      const key = sig(g);
      const hit = key && bySig.get(key);
      if (!hit) return bad(res, '指定的重复组不在本次扫描结果中（请重新扫描后再试）');
      if (!seen.has(key)) { seen.add(key); picked.push(hit); }
    }
    groupsToUse = picked;
  }
  // 硬链接合并（默认预览，dryRun true 时仅统计并签发一次性 planId）
  let mergedN = 0, failN = 0, refusedN = 0;
  let mapWriteFailed = 0, hardWarnings = [];
  const victims = [];
  const tally = function (rr) {
    for (const x of rr) {
      if (x.action === 'hardlink' || x.action === 'hardlink(预览)') {
        mergedN++; if (!dryRun) victims.push(x.to);
      } else if (x.action === 'refused') refusedN++;
      else if (x.action === 'fail') failN++;
    }
  };
  let previewPlanId = null;
  if (dryRun) {
    for (const g of groupsToUse) tally(dedupLib.hardlinkGroup(g, true));
    previewPlanId = issuePreview('dedup-hardlink', {
      roots: roots,
      minBytes: minBytes || null,
      groupSigs: groupsToUse.map(sig).sort(),
    });
  } else {
    // R3：真实合并放子进程（逐组落盘回滚记录）；不可硬杀。审计仍由父进程写。
    const tr = await taskRunner.runTask('dedupHardlink', { groups: groupsToUse });
    if (!tr || !tr.ok) return bad(res, (tr && tr.error) || '硬链接合并失败');
    mergedN = tr.hardlinked || 0;
    failN = tr.failed || 0;
    refusedN = tr.refused || 0;
    mapWriteFailed = tr.mapWriteFailed || 0;
    hardWarnings = Array.isArray(tr.warnings) ? tr.warnings : [];
    if (tr.victims && tr.victims.length) {
      appendDedupAudit('hardlink', tr.victims, mergedN, (failN || refusedN || mapWriteFailed) ? 'partial' : 'ok',
        { freedBytes: r.totalSaveBytes, ...(mapWriteFailed ? { mapWriteFailed: mapWriteFailed } : {}) });
    }
  }
  const out = { dryRun: dryRun, hardlinked: mergedN, failed: failN, refused: refusedN,
    totalSaveBytes: r.totalSaveBytes, skippedRoots: skippedRoots };
  if (previewPlanId) out.planId = previewPlanId;
  if (!dryRun) {
    out.partial = !!(failN || refusedN || mapWriteFailed);
    if (mapWriteFailed) {
      out.mapWriteFailed = mapWriteFailed;
      out.warnings = hardWarnings;
      out.warning = '硬链接回滚映射写入失败（' + mapWriteFailed + ' 项）：这些合并可能无法通过 rollback 还原';
    }
  }
  return ok(res, out);
}

// POST /api/similar {roots?, threshold?, minBytes?, maxFiles?, limit?} — 只读相似图片检测
async function apiSimilar(res, body) {
  let roots = Array.isArray(body.roots) ? body.roots.filter(Boolean) : [];
  if (!roots.length) {
    const rep = audit.readJson(audit.reportFile());
    const rp = rep && rep.summary && Array.isArray(rep.summary.roots) ? rep.summary.roots : [];
    if (rp.length) roots = rp;
  }
  if (!roots.length) return bad(res, '未指定扫描范围：请先执行主页扫描或显式传入 roots');
  // 参数校验：非法值返回 400，而不是静默改成别的阈值/忽略（旧实现 invalid threshold 忽略、
  // invalid minBytes 变 0 会扫描所有小文件）
  let threshold;
  if (body.threshold !== undefined && body.threshold !== null && body.threshold !== '') {
    const th = Number(body.threshold);
    if (!Number.isInteger(th)) return bad(res, 'threshold 必须是 0–7 的整数');
    if (th < 0 || th > 7) return bad(res, 'threshold 必须在 0–7 之间');
    threshold = th;
  }
  let minBytes;
  if (body.minBytes !== undefined && body.minBytes !== null && body.minBytes !== '') {
    const mb = Number(body.minBytes);
    if (!Number.isFinite(mb) || mb < 0) return bad(res, 'minBytes 必须是非负数');
    minBytes = Math.floor(mb);
  }
  let maxFiles;
  if (body.maxFiles !== undefined && body.maxFiles !== null && body.maxFiles !== '') {
    const mf = Number(body.maxFiles);
    if (!Number.isFinite(mf) || mf <= 0 || Math.floor(mf) !== mf) return bad(res, 'maxFiles 必须是正整数');
    maxFiles = mf;
  }
  let maxFileBytes;
  if (body.maxFileBytes !== undefined && body.maxFileBytes !== null && body.maxFileBytes !== '') {
    const mb = Number(body.maxFileBytes);
    if (!Number.isFinite(mb) || mb < 0) return bad(res, 'maxFileBytes 必须是非负数');
    maxFileBytes = Math.floor(mb);
  }
  let maxPixels;
  if (body.maxPixels !== undefined && body.maxPixels !== null && body.maxPixels !== '') {
    const mp = Number(body.maxPixels);
    if (!Number.isFinite(mp) || mp <= 0 || Math.floor(mp) !== mp) return bad(res, 'maxPixels 必须是正整数');
    maxPixels = mp;
  }
  const r = await taskRunner.runTask('similar', { roots: roots, threshold: threshold, minBytes: minBytes, maxFiles: maxFiles, maxFileBytes: maxFileBytes, maxPixels: maxPixels });
  if (!r || !r.ok) return bad(res, (r && r.error) || '相似图片扫描失败');
  const normalizedRoots = roots.map(function (r0) { return drivesLib.normalizeRoot(r0); });
  let limit = Number(body.limit);
  if (!Number.isFinite(limit) || limit <= 0) limit = 50;
  limit = Math.min(200, Math.floor(limit));
  const groups = r.groups.slice(0, limit);
  return ok(res, {
    roots: normalizedRoots,
    scanned: r.scanned,
    groupCount: r.groupCount,
    redundantFiles: r.redundantFiles,
    groups: groups,
    groupsTruncated: r.groups.length > groups.length,
    skipped: r.skipped,
    truncated: r.truncated,
    threshold: r.threshold,
    maxFileBytes: r.maxFileBytes,
    maxPixels: r.maxPixels,
    elapsedMs: r.elapsedMs,
    note: '只读检查，不删除任何文件。相似 ≠ 完全相同，删除前请人工确认。'
  });
}

// POST /api/oddities {roots?, maxItems?, maxFiles?, minAgeDays?} — 只读问题文件检测
// 评审 P1-13：扫目录是同步遍历（全盘可达 20 万文件），必须走 taskRunner 子进程，
// 否则会阻塞 serve 事件循环；worker 同时支持 maxFiles 上限与取消检查。
async function apiOddities(res, body) {
  let roots = Array.isArray(body.roots) ? body.roots.filter(Boolean) : [];
  if (!roots.length) {
    const rep = audit.readJson(audit.reportFile());
    roots = rep && rep.summary && Array.isArray(rep.summary.roots) ? rep.summary.roots : [];
  }
  if (!roots.length) return bad(res, '未指定扫描范围：请先执行主页扫描或显式传入 roots');
  let maxItems;
  if (body.maxItems !== undefined && body.maxItems !== null && body.maxItems !== '') {
    const n = Number(body.maxItems);
    if (!Number.isInteger(n) || n <= 0) return bad(res, 'maxItems 必须是正整数');
    maxItems = n;
  }
  let maxFiles;
  if (body.maxFiles !== undefined && body.maxFiles !== null && body.maxFiles !== '') {
    const n = Number(body.maxFiles);
    if (!Number.isInteger(n) || n <= 0) return bad(res, 'maxFiles 必须是正整数');
    maxFiles = n;
  }
  let maxMs;
  if (body.maxMs !== undefined && body.maxMs !== null && body.maxMs !== '') {
    const n = Number(body.maxMs);
    if (!Number.isFinite(n) || n < 0) return bad(res, 'maxMs 必须是非负数');
    maxMs = n;
  }
  let minAgeDays;
  if (body.minAgeDays !== undefined && body.minAgeDays !== null && body.minAgeDays !== '') {
    const n = Number(body.minAgeDays);
    if (!Number.isFinite(n) || n < 0) return bad(res, 'minAgeDays 必须是非负数');
    minAgeDays = n;
  }
  const r = await taskRunner.runTask('oddities', {
    roots: roots,
    maxItems: maxItems,
    maxFiles: maxFiles,
    maxMs: maxMs,
    minAgeDays: minAgeDays,
  });
  if (!r || !r.ok) return bad(res, (r && r.error) || '问题文件检测失败');
  return ok(res, {
    roots: r.roots, counts: r.counts, emptyFiles: r.emptyFiles, unreadable: r.unreadable,
    brokenLinks: r.brokenLinks, truncated: r.truncated, timedOut: !!r.timedOut, scanned: r.scanned,
    elapsedMs: r.elapsedMs, note: r.note,
  });
}

// POST /api/quota {drive, refresh}
async function apiQuota(res, body) {
  if (!isAdmin()) return bad(res, ADMIN_HINT, 403);
  const drive = /^[a-zA-Z]:/.test(body.drive || '') ? body.drive : 'C:';
  const d = /^([a-zA-Z]):/.exec(drive);
  if (!d) return bad(res, '无效盘符: ' + drive);
  const r = await taskRunner.runTask('quota', { drive: d[1].toUpperCase() + ':', refresh: body.refresh === true });
  if (!r || !r.ok) return bad(res, ((r && r.error) || '配额分析失败') + '（需要管理员权限且为 NTFS 卷）');
  return ok(res, { users: r.users, systemBytes: r.systemBytes, mftRecords: r.mftRecords, elapsedMs: r.elapsedMs, cache: r.cache || null,
    runlistTruncated: r.runlistTruncated === true ? true : undefined,
    warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined });
}

// GET/POST /api/config
function apiConfig(res, body) {
  const file = configLib.configPath();
  if (body && body.action === 'set' && body.key && body.value !== undefined) {
    // 与 CLI/MCP 共用 updateKey：只接受已声明标量叶子并做类型/范围/原型键校验；
    // 锁内 load→setKey→save，且配置文件损坏时拒绝覆盖。
    const r = configLib.updateKey(file, body.key, body.value);
    if (!r.ok) return bad(res, r.error);
    return ok(res, { saved: true, key: r.key, value: r.value, file: r.file });
  }
  if (body && body.action === 'reset') {
    const r = configLib.reset(file);
    if (!r.ok) return bad(res, r.error);
    return ok(res, { reset: true, file: r.file });
  }
  const st = configLib.loadWithStatus(file);
  const out = { config: st.config, file: file };
  if (st.warning) out.warning = st.warning;
  return ok(res, out);
}

// POST /api/schedule {action: add|run|list|remove, ...}
async function apiSchedule(res, body) {
  const action = body.action;
  if (action === 'add') {
    const r = scheduleLib.add({
      name: body.name, when: body.when, day: body.day, time: body.time,
      roots: Array.isArray(body.roots) ? body.roots : [], config: body.config
    }, IS_SEA);
    if (!r.ok) return bad(res, r.error);
    return ok(res, { note: r.note });
  }
  if (action === 'run') {
    const r = await withEngineLock(function () {
      return scheduleLib.run(body.name, engineRun).catch(function(e) { return { ok: false, error: e.message }; });
    });
    if (!r.ok) return bad(res, r.error);
    return ok(res, { summary: r.summary || null, reportFile: r.reportFile, mdFile: r.mdFile });
  }
  if (action === 'remove') {
    const r = scheduleLib.remove(body.name, IS_SEA);
    if (!r.ok) return bad(res, r.error);
    return ok(res, { note: r.note });
  }
  if (action === 'list') {
    return ok(res, { items: scheduleLib.list() });
  }
  return bad(res, 'schedule action: add | run | list | remove');
}

// GET  /api/recycle/list  — 仅本工具清理项（审计 + 恢复索引并集匹配）
function apiRecycleList(res) {
  const all = recyclebin.list();
  // D 整改：审计轮转后仍能通过独立恢复索引匹配；匹配规则统一在 lib/recycle-index.js。
  const items = recycleIndex.matchToolCleaned(all);
  // 未匹配本工具时，total 提示有可恢复项（避免误判为"空回收站"）
  return ok(res, { items: items, total: all.length, matched: items.length });
}

// POST /api/recycle/restore {keys:[], dryRun}
function apiRecycleRestore(res, body) {
  const dryRun = body.dryRun !== false; // 默认预览
  // R1（v0.40.0）：恢复也走两段式——dry-run 预览签发一次性 planId（登记 keys），
  // dryRun:false 必须带 planId 并只按登记的 keys 执行。
  let keys;
  if (!dryRun) {
    const hit = consumePreview(body.planId, 'recycle-restore');
    if (hit.error) return bad(res, hit.error);
    keys = Array.isArray(hit.entry.data.keys) ? hit.entry.data.keys.slice() : [];
  } else {
    keys = Array.isArray(body.keys) ? body.keys : [];
    if (!keys.length) return bad(res, 'keys required');
  }
  // 仅允许本工具清理过的项（审计 + 恢复索引并集；canonKey 兼容短名/规范路径差异）。
  // 预览与真实执行都必须校验：旧实现 dry-run 直接返回 wouldRestore，任意 key 都被说成可恢复。
  const all = recyclebin.list();
  const matched = recycleIndex.matchToolCleaned(all);
  if (!matched.length) return bad(res, 'key not in tool-cleaned set: ' + (keys[0] || ''));
  const matchedKeys = new Set(matched.map(function (x) { return String(x.key).toLowerCase(); }));
  for (const k of keys) if (!matchedKeys.has(String(k).toLowerCase())) return bad(res, 'key not in tool-cleaned set: ' + k);
  if (dryRun) {
    return ok(res, {
      dryRun: true, wouldRestore: keys.length,
      note: 'dry-run preview: ' + keys.length + ' items',
      planId: issuePreview('recycle-restore', { keys: keys }),
    });
  }
  const results = recyclebin.restore(keys);
  recycleIndex.forgetRestored(results);
  const okCount = results.filter(function(r){ return r.ok; }).length;
  audit.appendAudit({ ts: new Date().toISOString(), type: 'recycle-restore', action: 'recycle-restore', keys: keys, results: results, okCount: okCount });
  return ok(res, { restored: okCount, results: results });
}

// ---- 分发表 ----
// requireBody=true 对应旧实现的 `&& body && typeof body === 'object'`。
// 保留这层判断的意义：该带 body 却没带的请求应落到 404（与旧行为一致），
// 而不是进入 handler 后因 body 为 null 抛 TypeError。
const ROUTES = [
  { path: '/api/health', methods: ['GET'], fn: apiHealth },
  { path: '/api/tasks/active', methods: ['GET'], fn: apiTasksActive },
  { path: '/api/drives', methods: ['GET'], fn: apiDrives },
  { path: '/api/scan', methods: ['POST'], fn: apiScan, requireBody: true },
  { path: '/api/scan/status', methods: ['GET'], fn: apiScanStatus },
  { path: '/api/scan/cancel', methods: ['POST'], fn: apiScanCancel, requireBody: true },
  { path: '/api/report', methods: ['GET'], fn: apiReport },
  { path: '/api/reports', methods: ['GET'], fn: apiReports },
  { path: '/api/clean', methods: ['POST'], fn: apiClean, requireBody: true },
  { path: '/api/organize', methods: ['POST'], fn: apiOrganize, requireBody: true },
  { path: '/api/audit', methods: ['GET'], fn: apiAudit },
  { path: '/api/health-check', methods: ['GET'], fn: apiHealthCheck },
  { path: '/api/mftscan', methods: ['POST'], fn: apiMftscan, requireBody: true },
  { path: '/api/dedup', methods: ['POST'], fn: apiDedup, requireBody: true },
  { path: '/api/similar', methods: ['POST'], fn: apiSimilar, requireBody: true },
  { path: '/api/oddities', methods: ['POST'], fn: apiOddities, requireBody: true },
  { path: '/api/quota', methods: ['POST'], fn: apiQuota, requireBody: true },
  { path: '/api/config', methods: ['GET', 'POST'], fn: apiConfig },
  { path: '/api/schedule', methods: ['POST'], fn: apiSchedule, requireBody: true },
  { path: '/api/recycle/list', methods: ['GET'], fn: apiRecycleList },
  { path: '/api/recycle/restore', methods: ['POST'], fn: apiRecycleRestore, requireBody: true },
];

async function handleApi(pathname, body, res, qs, method) {
  const hasBody = !!(body && typeof body === 'object');
  const m = String(method || 'GET').toUpperCase();
  for (const r of ROUTES) {
    if (pathname !== r.path) continue;
    if (r.methods && r.methods.indexOf(m) < 0) {
      res.setHeader('Allow', r.methods.join(', '));
      send(res, 405, { ok: false, error: 'method not allowed: ' + m, allow: r.methods });
      return;
    }
    if (r.requireBody && !hasBody) return bad(res, '需要 JSON 对象请求体', 400);
    return r.fn(res, body, qs);
  }
  return bad(res, '未知 API: ' + pathname, 404);
}


// ---------- 静态前端托管（白名单扩展名 + 路径穿越防护） ----------
const STATIC_EXT = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2' };

function serveStatic(req, res, webDir) {
  // 评审 B6：decodeURIComponent 对畸形转义（/%、%zz）会抛 URIError，
  // 未捕获时直接打崩请求处理（本地 DoS）。现在失败即 400。
  let rel;
  try {
    rel = decodeURIComponent(req.url.split('?')[0]);
  } catch (e) {
    return bad(res, 'bad request: malformed URL escape', 400);
  }
  if (rel === '/') rel = '/index.html';
  const ext = path.extname(rel).toLowerCase();
  if (!STATIC_EXT[ext]) return bad(res, 'not found', 404);
  // 评审 P2-6：不能用 file.startsWith(webDir) 判定越界——
  // webDir=C:\app\web 时 C:\app\web-evil\x.js 也满足前缀匹配。改用 path.relative 语义。
  const root = path.resolve(webDir);
  const file = path.resolve(root, '.' + rel);
  const relToRoot = path.relative(root, file);
  if (relToRoot === '' || relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    return bad(res, 'forbidden', 403);
  }
  fs.readFile(file, function(err, data) {
    if (err) return bad(res, 'not found', 404);
    res.writeHead(200, { 'Content-Type': STATIC_EXT[ext], 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

// ---------- 入口 ----------
function start(opts) {
  const port = Number(opts.port) || 0;
  const token = opts.token || '';
  const webDir = opts.web ? path.resolve(opts.web) : null;
  const handleSignals = opts.handleSignals !== false;
  let addr = null;
  // 启动时清理上一次崩溃/强杀遗留的进度与取消标记文件（评审 P3-2）。
  try { sweepStaleServeTemp(); } catch (e) { /* ignore */ }

  const server = http.createServer(function(req, res) {
    const url = req.url || '/';
    const pathname = url.split('?')[0];
    const qs = new URLSearchParams(url.split('?')[1] || '');

    // 防 DNS rebinding：Host 必须存在且是 127.0.0.1:<port> 或 localhost:<port>
    // （旧实现 `if (host && ...)` 放行了缺失 Host 的请求，HTTP/1.0 可绕过）。
    const host = String(req.headers['host'] || '').toLowerCase();
    if (!host || (host !== '127.0.0.1:' + addr.port && host !== 'localhost:' + addr.port)) {
      send(res, 403, { ok: false, error: 'forbidden host' });
      return;
    }

    // API：除 /api/health 外全部鉴权
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/health') {
        handleApi(pathname, null, res, qs, req.method);
        return;
      }
      const auth = req.headers['authorization'] || '';
      // 评审 P2-7：默认只接受 Authorization 头。token 出现在 URL query 会进浏览器历史、
      // Referer 与代理日志；仅当前端调试时用 DSK_ALLOW_QUERY_TOKEN=1 显式放开。
      const allowQueryToken = process.env.DSK_ALLOW_QUERY_TOKEN === '1';
      const authOk = tokenEquals(auth, 'Bearer ' + token) || (allowQueryToken && tokenEquals(String(qs.get('token') || ''), token));
      if (!token || !authOk) {
        send(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      readBody(req).then(function(b) { return handleApi(pathname, b, res, qs, req.method); })
        .catch(function(e) { bad(res, e.message, 400); });
      return;
    }

    // 静态
    if (webDir) { serveStatic(req, res, webDir); return; }
    send(res, 404, { ok: false, error: 'not found' });
  });

  server.listen(port, '127.0.0.1', function() {
    addr = server.address();
    console.log('DSK_SERVE_URL=http://127.0.0.1:' + addr.port);
    console.log('DSK_SERVE_TOKEN=' + token);
  });

  let shuttingDown = false;
  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const job of jobs.values()) {
      try {
        if (!job.done) { job.cancelRequested = true; fs.writeFileSync(job.cancelPath, 'cancel', 'utf8'); }
      } catch (e) { /* ignore */ }
      try { job.proc.kill(); } catch (e) { /* ignore */ }
      cleanupJobFiles(job);
    }
    // T-03：只读子进程（similar/mft/quota/health/dedupScan）可以安全硬杀。
    // mutating 子进程（clean/organize/dedup hardlink）绝不能在写到一半时被杀：
    // 这里等它们自然结束（宽限 60s），超时只告警并继续等待（R3：等待循环抽成可行为测试的 waitForMutatingDrain）。
    try { taskRunner.killReadOnlySync(); } catch (e) { /* ignore */ }
    try { server.close(); } catch (e) { /* ignore */ }
    waitForMutatingDrain({
      getCount: function () { return taskRunner.activeMutatingCount(); },
      graceMs: 60000,
      pollMs: 200,
      onWarn: function (left) {
        console.error('[serve] mutating tasks still active after 60s; continuing to wait (will not kill mid-write): ' + left);
      },
      onDone: function () { process.exit(0); },
    });
  }
  if (handleSignals) {
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }

  return server;
}

// scheduleLib.run 需要的引擎调用（与 CLI 一致：engine.run 返回 {exitCode,data,error}）
async function engineRun(argv) {
  const { run } = require('./engine.js');
  return run(argv);
}

// D-b（R6，v0.28.0）：mutating 等待决策（纯函数，便于行为测试）。
// left 为 taskRunner.activeMutatingCount() 的返回值；-1（查询失败/未知）绝不能当作已归零。
// 返回 { done, warn }：只有 count===0 才 done；超过宽限只告警一次（warn），永不 done。
function mutatingWaitStep(left, elapsedMs, warned, graceMs) {
  if (left === 0) return { done: true, warn: false };
  const g = (typeof graceMs === 'number' && graceMs >= 0) ? graceMs : 60000;
  return { done: false, warn: !warned && elapsedMs >= g };
}

// D-b / R3（v0.29.0）：等待循环（可注入 getCount/now/grace/poll 以做行为测试）。
// 语义：只有 count===0 才 onDone；-1（查询失败/未知）与 >0 都继续等待；
// 超过宽限只调用一次 onWarn，永不自行终止（不杀 mutating 子进程）。
function waitForMutatingDrain(opts) {
  const o = opts || {};
  const getCount = typeof o.getCount === 'function' ? o.getCount : function () { return 0; };
  const graceMs = (typeof o.graceMs === 'number' && o.graceMs >= 0) ? o.graceMs : 60000;
  const pollMs = (typeof o.pollMs === 'number' && o.pollMs >= 0) ? o.pollMs : 200;
  const onWarn = typeof o.onWarn === 'function' ? o.onWarn : function () {};
  const onDone = typeof o.onDone === 'function' ? o.onDone : function () {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const started = now();
  let warned = false;
  (function step() {
    const left = getCount();
    const st = mutatingWaitStep(left, now() - started, warned, graceMs);
    if (st.done) { onDone(); return; }
    if (st.warn) { warned = true; onWarn(left); }
    setTimeout(step, pollMs);
  })();
}

module.exports = { start, VER, sweepStaleServeTemp, ROUTES, mutatingWaitStep, waitForMutatingDrain };