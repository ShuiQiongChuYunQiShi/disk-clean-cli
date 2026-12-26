// lib/task-runner.js — 只读长任务的子进程执行器 + 内存任务表（T-03）
//
// 作用：
//   · serve 的相似图片/MFT/配额/健康/查重扫描与 MCP 的对应只读工具通过
//     `runTask(name, args)` 在子进程里执行，父进程 await 结果——事件循环在任务
//     运行期间仍能响应 /api/health、取消与其它请求；
//   · MCP `disk_job` 的 start/status/cancel/list 用 `TaskRegistry` 在后台持有
//     只读子进程（同一套 spawn/取消/清理语义）。
//
// 协议（与 bin/disk-clean.js 的 --internal-task 分支对应）：
//   argv: --internal-task <name> --request <req.json> --result <res.json>
//         --progress <prog.json> --cancel-file <cancel.flag>
//   结果只写 result 文件 + stdout 一行 {ok:true}；诊断只写 stderr。退出码：
//   0 = 任务函数已返回（任务级 ok:false 也在 result 里）；1 = 任务异常；
//   2 = 未知任务/参数错误；3 = 协作取消。
//
// 只读与 mutating 任务都走子进程（静态 allowlist 见 worker-tasks.js）：只读子进程可在
// 超时/取消时直接 kill，mutating 子进程不可取消、不设 kill 定时器，只在请求内 await；
// 父进程退出前必须等 mutating 自然结束（serve shutdown / GUI 关窗已按此实现）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const workerTasks = require('./worker-tasks.js');
const statefile = require('./statefile.js');

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_CANCEL_GRACE_MS = 1500;
const DEFAULT_KILL_SETTLE_MS = 2000;
const DEFAULT_RESULT_TTL_MS = 30 * 60 * 1000;
const STALE_TASK_TEMP_MS = 60 * 60 * 1000;
const activeHandles = new Set();

let seaCached = null;
function isSea() {
  if (seaCached !== null) return seaCached;
  try { seaCached = !!(require('node:sea') && require('node:sea').isSea()); }
  catch (e) { seaCached = false; }
  return seaCached;
}

// 与 bin/disk-clean.js / lib/serve.js 的 --internal-scan 使用同一套 source/SEA 前缀。
// 非 SEA 固定仓库入口，绝不依赖 process.argv[1]（测试进程内启动时它会是测试脚本）。
function taskArgvPrefix(name) {
  if (isSea()) return ['--internal-task', name];
  return [path.join(__dirname, '..', 'bin', 'disk-clean.js'), '--internal-task', name];
}

function newId() {
  return Date.now().toString(36) + '-' + process.pid.toString(36) + '-' + crypto.randomBytes(4).toString('hex');
}
function safeUnlink(p) { try { if (p) fs.unlinkSync(p); } catch (e) { /* ignore */ } }
function readJsonQuiet(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { return null; }
}

// 启动清理（评审 P2-3）：进程崩溃/被强杀会在临时目录留下 dsk-task-<id>.{req,res,prog}.json
// 与 .cancel.flag。只删超过 maxAgeMs 的文件，避免影响其它并存进程正在使用的任务文件
// （只读任务最长 30 分钟超时，1 小时阈值足够保守）。
function sweepStaleTaskTemp(dir, maxAgeMs) {
  const base = dir || os.tmpdir();
  const maxAge = Number.isFinite(Number(maxAgeMs)) ? Math.max(0, Number(maxAgeMs)) : STALE_TASK_TEMP_MS;
  const removed = [];
  let names;
  try { names = fs.readdirSync(base); } catch (e) {
    return { ok: false, removed: removed, error: e && e.message ? e.message : String(e) };
  }
  const now = Date.now();
  for (const name of names) {
    if (name.indexOf('dsk-task-') !== 0) continue;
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
// 模块加载（进程/服务启动）时清理一次陈旧残留。
try { sweepStaleTaskTemp(); } catch (e) { /* ignore */ }

// 启动一个内部任务子进程。返回 handle：{ id, name, proc, paths, promise, cancel(), ... }
// promise 解析为任务级结果对象（task.run 的返回值；传输失败/超时/取消为 {ok:false,error,...}）。
// 策略：只读任务可取消、超时可硬杀；mutating 任务不可取消、不设 kill 定时器
// （写操作中途被杀可能留下半完成状态，宁可等它自己结束并把超时如实报告）。
function startTask(name, args, opts) {
  const task = workerTasks.getTask(name);
  if (!task) throw new Error('未知内部任务: ' + String(name));
  const cancellable = !!task.readOnly;
  const o = Object.assign({
    timeoutMs: cancellable ? DEFAULT_TIMEOUT_MS : 0,
    cancelGraceMs: DEFAULT_CANCEL_GRACE_MS,
    progressPollMs: 400,
  }, opts || {});
  const id = newId();
  const base = path.join(os.tmpdir(), 'dsk-task-' + id);
  const paths = {
    request: base + '.req.json',
    result: base + '.res.json',
    progress: base + '.prog.json',
    cancel: base + '.cancel.flag',
  };
  let proc;
  try {
    fs.writeFileSync(paths.request, JSON.stringify({ args: (args && typeof args === 'object' && !Array.isArray(args)) ? args : {} }), 'utf8');
    const argv = taskArgvPrefix(name).concat([
      '--request', paths.request,
      '--result', paths.result,
      '--progress', paths.progress,
      '--cancel-file', paths.cancel,
    ]);
    proc = spawn(process.execPath, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    for (const p of Object.values(paths)) safeUnlink(p);
    throw e;
  }

  let settled = false;
  let timedOut = false;
  let cancelTimer = null;
  let timeoutTimer = null;
  let progressTimer = null;
  let settleTimer = null;
  let resolvePromise = null;
  const settleFallbackMs = Number.isFinite(Number(o.killSettleMs))
    ? Math.max(0, Number(o.killSettleMs)) : DEFAULT_KILL_SETTLE_MS;

  const handle = {
    id: id,
    name: name,
    proc: proc,
    paths: paths,
    startedAt: Date.now(),
    startedAtIso: new Date().toISOString(),
    done: false,
    state: 'running',
    exitCode: null,
    cancelled: false,
    cancelRequested: false,
    error: null,
    result: null,
    stdoutTail: '',
    stderrTail: '',
    timeoutMs: o.timeoutMs,
    readOnly: !!task.readOnly,
    cancellable: cancellable,
    cancel: function (graceMs) {
      if (settled || handle.done) return false;
      if (!cancellable) {
        // mutating 任务不接受取消：只记录意图，不写取消标记、不设 kill 定时器。
        handle.cancelRequested = true;
        return false;
      }
      handle.cancelRequested = true;
      try { fs.writeFileSync(paths.cancel, 'cancel', 'utf8'); } catch (e) { /* ignore */ }
      const ms = Number.isFinite(Number(graceMs)) ? Number(graceMs) : o.cancelGraceMs;
      if (!cancelTimer) {
        cancelTimer = setTimeout(function () {
          if (settled) return;
          try { proc.kill(); } catch (e) { /* ignore */ }
          armKillFallback();
        }, Math.max(0, ms));
        if (cancelTimer.unref) cancelTimer.unref();
      }
      return true;
    },
    kill: function () {
      if (settled) return;
      try { proc.kill(); } catch (e) { /* ignore */ }
      armKillFallback();
    },
    progress: function () { return readJsonQuiet(paths.progress); },
  };

  function finalize(outcome, code) {
    if (settled) return;
    settled = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (progressTimer) clearTimeout(progressTimer);
    if (cancelTimer) clearTimeout(cancelTimer);
    if (settleTimer) clearTimeout(settleTimer);
    activeHandles.delete(handle);
    handle.done = true;
    handle.exitCode = (code === undefined || code === null) ? null : code;
    handle.result = outcome;
    handle.cancelled = !!(outcome && outcome.cancelled) || handle.cancelRequested;
    handle.error = (outcome && outcome.ok === false) ? (outcome.error || '任务失败') : null;
    handle.state = handle.cancelled ? 'cancelled' : ((outcome && outcome.ok === false) ? 'failed' : 'done');
    for (const p of Object.values(paths)) safeUnlink(p);
    if (resolvePromise) resolvePromise(outcome);
  }

  // 兜底 settle（评审 P2-3）：kill 抛错或进程不响应终止时，close 可能永不到来；
  // 到宽限期后强制结束 promise，避免调用方永久挂起。真正 close 稍后到达时被 settled 忽略。
  function armKillFallback() {
    if (settled || settleTimer) return;
    settleTimer = setTimeout(function () {
      if (settled) return;
      if (timedOut) {
        finalize({ ok: false, error: '任务超时（' + Math.round(o.timeoutMs / 1000) + 's）：' + name + '（进程未在终止宽限期内退出）' }, -1);
      } else if (handle.cancelRequested) {
        finalize({ ok: false, cancelled: true, error: '任务已取消（进程未在终止宽限期内退出）' }, -1);
      } else {
        finalize({ ok: false, error: '任务进程终止失败：' + name }, -1);
      }
    }, settleFallbackMs);
    if (settleTimer.unref) settleTimer.unref();
  }

  handle.promise = new Promise(function (resolve) {
    resolvePromise = resolve;
    const pollProgress = function () {
      if (settled) return;
      if (typeof o.onProgress === 'function') {
        const p = readJsonQuiet(paths.progress);
        if (p) { try { o.onProgress(p); } catch (e) { /* ignore */ } }
      }
      progressTimer = setTimeout(pollProgress, Math.max(100, o.progressPollMs));
      if (progressTimer.unref) progressTimer.unref();
    };
    if (typeof o.onProgress === 'function') pollProgress();
    if (cancellable && Number(o.timeoutMs) > 0) {
      timeoutTimer = setTimeout(function () {
        if (settled) return;
        timedOut = true;
        try { proc.kill(); } catch (e) { /* ignore */ }
        armKillFallback();
      }, o.timeoutMs);
      if (timeoutTimer.unref) timeoutTimer.unref();
    }

    proc.stdout.on('data', function (d) { handle.stdoutTail = (handle.stdoutTail + d.toString('utf8')).slice(-65536); });
    proc.stderr.on('data', function (d) { handle.stderrTail = (handle.stderrTail + d.toString('utf8')).slice(-65536); });
    proc.on('error', function (e) {
      finalize({ ok: false, error: '无法启动任务进程: ' + (e && e.message ? e.message : String(e)) }, -1);
    });
    proc.on('close', function (code) {
      if (settled) return;
      if (timedOut) {
        finalize({ ok: false, error: '任务超时（' + Math.round(o.timeoutMs / 1000) + 's）：' + name }, code);
        return;
      }
      const resDoc = readJsonQuiet(paths.result);
      if (resDoc && resDoc.ok === true && resDoc.result && typeof resDoc.result === 'object') {
        finalize(resDoc.result, code);
        return;
      }
      let errText = handle.stderrTail.trim();
      const lastLine = handle.stdoutTail.trim().split('\n').pop();
      if (lastLine) {
        try {
          const j = JSON.parse(lastLine);
          if (j && j.error) errText = j.error;
          if (j && j.ok === true && j.result && typeof j.result === 'object') { finalize(j.result, code); return; }
        } catch (e) { /* ignore */ }
      }
      if (handle.cancelRequested || code === 3) {
        finalize({ ok: false, cancelled: true, error: errText || '任务已取消' }, code);
        return;
      }
      if (code !== 0) {
        finalize({ ok: false, error: errText || ('内部任务失败 (exit ' + code + ')') }, code);
        return;
      }
      finalize({ ok: false, error: '内部任务未返回结果：' + name }, code);
    });
  });

  activeHandles.add(handle);
  return handle;
}

// 同步 verify/测试用：只终止**只读**任务（可安全硬杀）；mutating 任务留给调用方宽限等待。
function killReadOnlySync() {
  for (const h of Array.from(activeHandles)) {
    if (!h.readOnly) continue;
    try { fs.writeFileSync(h.paths.cancel, 'cancel', 'utf8'); } catch (e) { /* ignore */ }
    try { h.kill(); } catch (e) { /* ignore */ }
  }
}
function killActiveSync() {
  for (const h of Array.from(activeHandles)) {
    try { fs.writeFileSync(h.paths.cancel, 'cancel', 'utf8'); } catch (e) { /* ignore */ }
    try { h.kill(); } catch (e) { /* ignore */ }
  }
}
function activeCount() { return activeHandles.size; }
function activeMutatingCount() {
  let n = 0;
  for (const h of activeHandles) if (!h.readOnly) n++;
  return n;
}

// 一次性执行：await 子进程结果（任务级结果对象）。
// opts.onProgress(progressObj) 轮询 worker 进度文件；opts.signal（AbortSignal）只对
// 可取消的只读任务生效（mutating 任务收到 abort 也只记录、不打断）。
function runTask(name, args, opts) {
  if (!workerTasks.getTask(name)) return Promise.resolve({ ok: false, error: '未知内部任务: ' + String(name) });
  const o = Object.assign({}, opts || {});
  const signal = o.signal;
  delete o.signal;
  let handle = null;
  let alreadyAborted = false;
  let onAbort = null;
  const detachAbort = function () {
    if (onAbort && signal && typeof signal.removeEventListener === 'function') {
      try { signal.removeEventListener('abort', onAbort); } catch (e) { /* ignore */ }
    }
    onAbort = null;
  };
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) alreadyAborted = true;
    else {
      onAbort = function () { if (handle) handle.cancel(0); };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  try { handle = startTask(name, args, o); }
  catch (e) { detachAbort(); return Promise.resolve({ ok: false, error: e && e.message ? e.message : String(e) }); }
  if (alreadyAborted) handle.cancel(0);
  // 任务结束后移除 abort 监听（评审 P2-3）：长期存活的 AbortSignal 上不应累积已完成任务的回调。
  return handle.promise.then(function (r) { detachAbort(); return r; }, function (e) { detachAbort(); throw e; });
}

// 后台只读任务表（MCP disk_job 用；父进程内存态，不落盘）。
// 结果 TTL（评审 P2-3）：已完成任务的结果保留 resultTtlMs（默认 30 分钟），到期自动清理，
// 避免 20 个任务的大结果常驻内存；运行中的任务不受 TTL 影响。
class TaskRegistry {
  constructor(opts) {
    const o = opts || {};
    this.maxJobs = Math.max(1, Number(o.maxJobs) || 20);
    this.maxActive = Math.max(1, Number(o.maxActive) || 1);
    this.timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;
    this.resultTtlMs = Number(o.resultTtlMs) > 0 ? Number(o.resultTtlMs) : DEFAULT_RESULT_TTL_MS;
    this.jobs = new Map();
    this.store = o.store || null;
    this.expiredIds = new Set();
    if (this.store) this._loadPersisted();
  }
  _rememberExpired(id) {
    this.expiredIds.add(id);
    if (this.expiredIds.size > 500) this.expiredIds.delete(this.expiredIds.keys().next().value);
  }
  _persist(job) {
    if (!this.store || !job || typeof this.store.save !== 'function') return null;
    const rec = {
      jobId: job.id, kind: job.kind, state: job.state, done: !!job.done,
      cancelled: !!job.cancelled, startedAt: job.startedAt, finishedAt: job.finishedAt || null,
      error: job.error || null,
      result: job.done ? (job.result === undefined ? null : job.result) : null,
      interrupted: !!job.interrupted,
      updatedAt: new Date().toISOString(),
    };
    const w = this.store.save(rec);
    if (w && w.ok === false) job.persistError = w.error;
    return w;
  }
  // 启动扫描（R3）：加载磁盘上的任务记录。已完成的恢复可查询；运行中的记录说明父进程
  // 在任务结束前退出——无法重新附着子进程，如实标为 failed/interrupted（不伪造结果）。
  _loadPersisted() {
    try {
      if (typeof this.store.pruneExpired === 'function') this.store.pruneExpired(this.resultTtlMs, Date.now());
      const loaded = typeof this.store.loadAll === 'function' ? this.store.loadAll() : { records: [] };
      const records = (loaded.records || []).slice().sort(function (a, b) {
        return String(a.startedAt).localeCompare(String(b.startedAt));
      });
      while (records.length > this.maxJobs) {
        const old = records.shift();
        if (typeof this.store.remove === 'function') this.store.remove(old.jobId);
      }
      const now = Date.now();
      for (const rec of records) {
        const job = {
          id: rec.jobId, kind: rec.kind, handle: null, state: rec.state, done: !!rec.done,
          cancelled: !!rec.cancelled, startedAt: rec.startedAt, finishedAt: rec.finishedAt || null,
          finishedAtMs: rec.finishedAt ? (Date.parse(rec.finishedAt) || now) : null,
          error: rec.error || null,
          result: rec.done && rec.result !== undefined ? rec.result : null,
          interrupted: postInterrupted(rec),
        };
        const wasRunning = !rec.done || rec.state === 'running';
        if (wasRunning) {
          job.done = true;
          job.state = 'failed';
          job.interrupted = true;
          job.finishedAt = new Date(now).toISOString();
          job.finishedAtMs = now;
          job.error = '任务在服务重启后中断（结果不可恢复，请重新启动）';
          job.result = { ok: false, error: job.error };
          this._persist(job);
        }
        this.jobs.set(job.id, job);
      }
    } catch (e) { /* 加载失败不应让任务表不可用 */ }
  }
  _prune() {
    const now = Date.now();
    for (const [id, j] of this.jobs) {
      if (j.done && j.finishedAtMs && (now - j.finishedAtMs) > this.resultTtlMs) {
        this.jobs.delete(id);
        this._rememberExpired(id);
        if (this.store && typeof this.store.remove === 'function') this.store.remove(id);
      }
    }
  }
  _activeCount() {
    let n = 0;
    for (const j of this.jobs.values()) if (!j.done) n++;
    return n;
  }
  _snapshot(job, includeResult) {
    const out = {
      jobId: job.id,
      kind: job.kind,
      state: job.state,
      done: job.done,
      cancelled: job.cancelled,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      progress: job.handle ? job.handle.progress() : null,
    };
    if (job.interrupted) out.interrupted = true;
    if (job.persistError) out.persistError = job.persistError;
    if (job.done) {
      out.error = job.error;
      if (includeResult !== false) out.result = job.result;
    } else {
      out.error = null;
    }
    return out;
  }
  start(kind, args) {
    if (!workerTasks.getTask(kind)) return { ok: false, error: '未知或不允许的任务类型：' + String(kind) };
    if (!workerTasks.isReadOnly(kind)) return { ok: false, error: '只读任务才允许后台执行：' + String(kind) };
    this._prune();
    if (this._activeCount() >= this.maxActive) {
      return { ok: false, error: '已有后台任务运行中（并发上限 ' + this.maxActive + '），请等待完成或先取消' };
    }
    let h;
    try { h = startTask(kind, args, { timeoutMs: this.timeoutMs }); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
    const job = {
      id: h.id,
      kind: kind,
      handle: h,
      state: 'running',
      done: false,
      cancelled: false,
      startedAt: h.startedAtIso,
      finishedAt: null,
      finishedAtMs: null,
      error: null,
      result: null,
      interrupted: false,
    };
    this.jobs.set(job.id, job);
    const self = this;
    this._persist(job); // 先落盘 running 记录：若父进程崩溃，重启后可报告“中断”
    h.promise.then(function (res) {
      job.done = true;
      job.finishedAt = new Date().toISOString();
      job.finishedAtMs = Date.now();
      job.result = res;
      job.cancelled = !!(res && res.cancelled) || h.cancelRequested;
      job.error = (res && res.ok === false) ? (res.error || '任务失败') : null;
      job.state = job.cancelled ? 'cancelled' : ((res && res.ok === false) ? 'failed' : 'done');
      self._persist(job);
    }, function (e) {
      job.done = true;
      job.finishedAt = new Date().toISOString();
      job.finishedAtMs = Date.now();
      job.error = e && e.message ? e.message : String(e);
      job.result = { ok: false, error: job.error };
      job.state = 'failed';
      self._persist(job);
    });
    // 超出容量时淘汰最旧的已完成任务（只淘汰 done 的，运行中的不能丢）；同时删磁盘记录
    if (this.jobs.size > this.maxJobs) {
      this._prune();
      for (const [id, j] of this.jobs) {
        if (j.done) {
          this.jobs.delete(id);
          if (this.store && typeof this.store.remove === 'function') this.store.remove(id);
          break;
        }
      }
    }
    return { ok: true, jobId: job.id, kind: kind, state: 'running' };
  }
  status(id) {
    this._prune();
    const key = String(id || '');
    const job = this.jobs.get(key);
    if (!job) {
      if (this.expiredIds.has(key)) {
        return { ok: false, code: 'JOB_EXPIRED', error: '任务已过期（结果已清理）：' + key, hint: '重新启动任务' };
      }
      return { ok: false, code: 'JOB_NOT_FOUND', error: '未知任务: ' + key };
    }
    return Object.assign({ ok: true }, this._snapshot(job, true));
  }
  cancel(id) {
    const key = String(id || '');
    const job = this.jobs.get(key);
    if (!job) {
      if (this.expiredIds.has(key)) {
        return { ok: false, code: 'JOB_EXPIRED', error: '任务已过期（结果已清理），无法取消：' + key };
      }
      return { ok: false, code: 'JOB_NOT_FOUND', error: '未知任务: ' + key };
    }
    if (job.done) return { ok: false, code: 'JOB_FINISHED', error: '任务已结束，无法取消' };
    const ok = job.handle.cancel();
    if (!ok) return { ok: false, code: 'JOB_FINISHED', error: '任务已结束，无法取消' };
    return { ok: true, jobId: job.id, cancelled: true, note: '已请求取消；只读任务将被终止' };
  }
  list(limit) {
    this._prune();
    const n = Math.max(1, Math.min(100, Number(limit) || 20));
    return Array.from(this.jobs.values()).slice(-n).reverse().map(function (j) { return this._snapshot(j, false); }, this);
  }
  cancelAll() {
    for (const job of this.jobs.values()) {
      if (job.done) continue;
      try { job.handle.cancel(0); } catch (e) { /* ignore */ }
      try { job.handle.kill(); } catch (e) { /* ignore */ }
    }
  }
}

// 兼容旧持久化记录：interrupted 字段来自记录本身（运行中恢复时会强制改为 true）。
function postInterrupted(rec) { return !!(rec && rec.interrupted === true); }

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_KILL_SETTLE_MS,
  DEFAULT_RESULT_TTL_MS,
  taskArgvPrefix,
  startTask,
  runTask,
  TaskRegistry,
  killActiveSync,
  killReadOnlySync,
  activeCount,
  activeMutatingCount,
  sweepStaleTaskTemp,
  isSea,
};
