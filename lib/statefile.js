// lib/statefile.js — 状态文件的跨进程锁与原子事务（T-02）
//
// 背景：~/.disk-clean/ 下的 config / dedup-map / organize-map / health-history / audit /
// reports 都是「读-改-写」。旧实现只做「临时文件 + rename」保证不写半截 JSON，但
// 两个进程同时读旧值再各自写回时仍会丢更新（后写者覆盖先写者），并发轮转/裁剪还可能
// 删除别人刚写入的记录。这里提供统一的最小底座：
//   · 旁路锁文件 <file>.lock：openSync('wx') 原子占位，内容 {pid, host, nonce, createdAt}；
//   · 持有者已退出或锁过期时把锁文件原子移到 .stale-* 隔离后清理，避免两个进程同时破锁；
//   · 释放前核对 nonce，绝不删除别人的锁；
//   · 写状态文件统一走同目录唯一临时文件 + fsync + rename（Windows 瞬时 EPERM/EBUSY 重试）；
//   · mutateJsonSync / mutateJson：持锁读 → 变换 → 原子写/删除，支持 expectedRev CAS。
//
// 全部同步 API 是为了兼容现有同步调用方；withLock 异步版给 organize.apply / rollback 这类
// 需要跨 await 持有锁的长操作使用（带心跳刷新 mtime，防止被当成过期锁接管）。
// 同步锁（withLockSync / mutateJsonSync）不带心跳：只应包住短小的状态文件事务；
// 任何可能超过 staleMs 的临界区必须改用异步 withLock（同步 JS 阻塞期间无法刷新 mtime）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DELETE = Symbol('statefile.DELETE');
const RENAME_RETRY_CODES = ['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'];
// v0.33.0：Windows 瞬时文件占用错误（delete-pending / 杀毒扫描 / 共享冲突）——
// open('wx') / unlink / append 在锁竞争下可能返回 EPERM/EACCES/EBUSY 而不是 EEXIST/ENOENT。
const TRANSIENT_FS_CODES = ['EPERM', 'EACCES', 'EBUSY'];
function isTransientFsError(e) { return !!(e && TRANSIENT_FS_CODES.indexOf(e.code) >= 0); }
// 对幂等文件操作做有限次短退避重试；非瞬时错误立即抛出（保留原错误码）。
function retryTransientSync(fn, attempts, delayMs) {
  const n = Math.max(1, attempts || 4);
  const d = Math.max(1, delayMs || 10);
  let lastErr = null;
  for (let i = 0; i < n; i++) {
    try { return fn(); } catch (e) {
      lastErr = e;
      if (!isTransientFsError(e) || i === n - 1) throw e;
      sleepSync(d);
    }
  }
  throw lastErr;
}
const DEFAULTS = {
  timeoutMs: 5000,
  staleMs: 30000,
  retryMs: 20,
  heartbeatMs: 5000,
  renameRetries: 6,
  deadOwnerGraceMs: 250,
};

// 同进程可重入：同一文件在 sync 调用栈里重复加锁直接执行（例如 config.updateKey
// 内部再调用某个也加锁的辅助函数）。异步锁不参与此表，由文件锁本身串行。
const heldSync = new Map();
// 当前进程持有的异步锁路径 -> 重入深度：sync 调用撞上自己进程的异步锁时不能阻塞等待
// （事件循环被占住会让异步操作永远无法释放），直接按可重入执行；异步锁嵌套自身同样
// 可重入（评审 P2-1：旧实现嵌套异步 withLock 会等到超时）。
const heldAsync = new Map();

function sleepSync(ms) {
  const n = Math.max(1, Math.floor(ms));
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, n);
  } catch (e) {
    const end = Date.now() + n;
    while (Date.now() < end) { /* fallback spin */ }
  }
}
function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, Math.max(1, Math.floor(ms))); });
}
function nonce() { return crypto.randomBytes(12).toString('hex'); }
function normOpts(opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  if (o.timeoutMs === 0) o.timeoutMs = 1;
  return o;
}
function lockPathFor(file) { return path.resolve(file) + '.lock'; }

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) {
    // EPERM = 进程存在但无权限；ESRCH = 不存在。
    return !!(e && e.code === 'EPERM');
  }
}

function releaseLock(lockFile, myNonce) {
  try {
    const raw = fs.readFileSync(lockFile, 'utf8');
    const p = JSON.parse(raw);
    if (!p || p.nonce !== myNonce) return false; // 已不是我们的锁，不能删
    // v0.33.0：锁释放的 unlink 在 Windows 上可能瞬时 EPERM/EBUSY（持有读句柄/扫描占用），
    // 短重试避免残留锁文件把后续进程拖到 LOCK_TIMEOUT。
    retryTransientSync(function () { fs.unlinkSync(lockFile); }, 4, 10);
    return true;
  } catch (e) { return false; }
}

// 检查并隔离过期锁。返回 true 表示调用方可以立即重试占用。
function breakStaleLock(lockFile, o) {
  let raw = null, st = null;
  try {
    st = fs.statSync(lockFile);
    raw = fs.readFileSync(lockFile, 'utf8');
  } catch (e) {
    return !!(e && e.code === 'ENOENT');
  }
  let payload = null;
  try { payload = JSON.parse(raw); } catch (e) { payload = null; }
  const age = Date.now() - (st && st.mtimeMs ? st.mtimeMs : 0);
  let stale = age > o.staleMs;
  if (!stale && payload && payload.host === os.hostname() && Number.isInteger(payload.pid) && age > o.deadOwnerGraceMs) {
    if (!pidAlive(payload.pid)) stale = true;
  }
  if (!stale) return false;
  // 原子移走再校验：若在我们读取之后锁被新持有者替换，必须还回去而不是删掉。
  const quarantine = lockFile + '.stale-' + nonce();
  try { fs.renameSync(lockFile, quarantine); } catch (e) { return !!(e && e.code === 'ENOENT'); }
  let movedRaw = null;
  try { movedRaw = fs.readFileSync(quarantine, 'utf8'); } catch (e) { movedRaw = null; }
  let moved = null;
  try { moved = movedRaw ? JSON.parse(movedRaw) : null; } catch (e) { moved = null; }
  const same = raw === movedRaw || (payload && moved && payload.nonce === moved.nonce && payload.createdAt === moved.createdAt);
  if (!same) {
    // 代际校验失败：我们移走的是另一个新持有者的锁。锁位空闲就原样还回去；
    // 若锁位已被第三个持有者占用，绝不删隔离文件（那会抹掉一个仍在生效的锁），
    // 只能交由 tryAcquire 的代际校验让失去锁的进程重试/退出临界区。
    try { if (!fs.existsSync(lockFile)) fs.renameSync(quarantine, lockFile); } catch (e) { /* ignore */ }
    return false;
  }
  try { fs.unlinkSync(quarantine); } catch (e) { /* ignore */ }
  return true;
}

function tryAcquire(lockFile, o, myNonce) {
  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  } catch (e) { /* 目录创建失败下面 open 会给出明确错误 */ }
  for (;;) {
    let fd = null;
    try {
      fd = fs.openSync(lockFile, 'wx');
      const payload = {
        pid: process.pid,
        host: os.hostname(),
        nonce: myNonce,
        createdAt: new Date().toISOString(),
        purpose: o.purpose || null,
      };
      try {
        fs.writeSync(fd, JSON.stringify(payload));
        try { fs.fsyncSync(fd); } catch (e) { /* ignore */ }
      } finally { fs.closeSync(fd); }
      // 代际校验（评审 P2-1）：写入后重新读锁文件确认仍是自己的 nonce。
      // 若在 open 与 write 之间被 breakStaleLock 误隔离/替换，放弃本次获取并重试，
      // 避免两个持有者同时进入临界区（旧实现写完即假定成功）。
      let self = null;
      try { self = JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch (e) { self = null; }
      if (!self || self.nonce !== myNonce) {
        // v0.41.0：自校验失败时不能留下自己刚创建的锁。若锁文件已无法解析（!self），
        // 清理掉它再让 acquireSync 重试；若读到了别人的有效 nonce（说明已被替换），
        // 绝不能删别人的锁，只放弃本次获取。
        if (!self) { try { fs.unlinkSync(lockFile); } catch (e2) { /* ignore */ } }
        return null;
      }
      return payload;
    } catch (e) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (e2) { /* ignore */ }
        // open 成功但写入/关闭阶段瞬时失败：清理自己刚创建的锁文件，避免留下无法解析的锁。
        if (isTransientFsError(e)) { try { fs.unlinkSync(lockFile); } catch (e2) { /* ignore */ } }
      }
      // v0.33.0：Windows 上 openSync('wx') 在锁文件 delete-pending / 共享冲突 / 扫描占用时
      // 可能返回 EPERM/EACCES/EBUSY 而不是 EEXIST；当作瞬时锁竞争返回 null，由 acquireSync
      // 按 retryMs 重试到 timeoutMs（旧实现只放行 EEXIST，瞬时 EPERM 直接冒泡为失败）。
      if (isTransientFsError(e)) return null;
      if (!e || e.code !== 'EEXIST') throw e;
      if (breakStaleLock(lockFile, o)) continue;
      return null;
    }
  }
}

function lockTimeoutError(lockFile, o) {
  const err = new Error('状态文件锁超时（' + o.timeoutMs + 'ms）：' + lockFile);
  err.code = 'LOCK_TIMEOUT';
  return err;
}

function acquireSync(lockFile, o) {
  const myNonce = nonce();
  const deadline = Date.now() + o.timeoutMs;
  for (;;) {
    const acq = tryAcquire(lockFile, o, myNonce);
    if (acq) return acq;
    const left = deadline - Date.now();
    if (left <= 0) throw lockTimeoutError(lockFile, o);
    sleepSync(Math.min(o.retryMs, left));
  }
}

function withLockSync(file, fn, opts) {
  const o = normOpts(opts);
  const lockFile = lockPathFor(file);
  // 可重入：同进程的 sync 锁或 async 锁已持有该路径时直接执行。
  if (heldSync.has(lockFile) || heldAsync.has(lockFile)) {
    heldSync.set(lockFile, (heldSync.get(lockFile) || 0) + 1);
    try { return fn(); } finally {
      const d = (heldSync.get(lockFile) || 1) - 1;
      if (d <= 0) heldSync.delete(lockFile); else heldSync.set(lockFile, d);
    }
  }
  const acq = acquireSync(lockFile, o);
  heldSync.set(lockFile, 1);
  try {
    return fn();
  } finally {
    heldSync.delete(lockFile);
    releaseLock(lockFile, acq.nonce);
  }
}

async function withLock(file, fn, opts) {
  const o = normOpts(opts);
  const lockFile = lockPathFor(file);
  // 同进程可重入（评审 P2-1）：已在 async 或 sync 锁内时直接执行，不重复获取文件锁，
  // 否则嵌套调用会等到 timeoutMs 失败。
  if (heldAsync.has(lockFile) || heldSync.has(lockFile)) {
    const prev = heldAsync.get(lockFile) || 0;
    heldAsync.set(lockFile, prev + 1);
    try { return await fn(); } finally {
      const d = (heldAsync.get(lockFile) || 1) - 1;
      if (d <= 0) heldAsync.delete(lockFile); else heldAsync.set(lockFile, d);
    }
  }
  const myNonce = nonce();
  const deadline = Date.now() + o.timeoutMs;
  let acq = null;
  for (;;) {
    acq = tryAcquire(lockFile, o, myNonce);
    if (acq) break;
    const left = deadline - Date.now();
    if (left <= 0) throw lockTimeoutError(lockFile, o);
    await sleep(Math.min(o.retryMs, left));
  }
  heldAsync.set(lockFile, 1);
  let hb = null;
  const hbMs = Math.max(50, Math.min(o.heartbeatMs, Math.floor(o.staleMs / 3)));
  if (hbMs > 0) {
    hb = setInterval(function () {
      try {
        // 心跳前确认锁仍归自己（可能已被过期清理误隔离）：不是自己的锁绝不刷新 mtime。
        const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (!cur || cur.nonce !== myNonce) { clearInterval(hb); hb = null; return; }
        const now = new Date(); fs.utimesSync(lockFile, now, now);
      } catch (e) { /* ignore */ }
    }, hbMs);
    if (hb.unref) hb.unref();
  }
  try {
    return await fn();
  } finally {
    if (hb) clearInterval(hb);
    heldAsync.delete(lockFile);
    releaseLock(lockFile, acq.nonce);
  }
}

function renameWithRetrySync(src, dst, opts) {
  const o = normOpts(opts);
  const retries = Math.max(1, o.renameRetries | 0 || 6);
  let lastErr = null;
  for (let i = 0; i < retries; i++) {
    try { fs.renameSync(src, dst); return true; } catch (e) {
      lastErr = e;
      if (!e || RENAME_RETRY_CODES.indexOf(e.code) < 0) throw e;
      if (i < retries - 1) sleepSync(Math.min(120, o.retryMs * (i + 1)));
    }
  }
  throw lastErr;
}

function atomicWriteFileSync(file, data, opts) {
  const o = normOpts(opts);
  const dir = path.dirname(file);
  const tmp = path.join(dir, '.' + path.basename(file) + '.tmp-' + process.pid + '-' + nonce());
  let fd = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    // v0.33.0：临时文件 open/write/close 对瞬时占用做短重试（rename 已有重试）；
    // 每次失败先清理半成品 tmp，避免下一次 open('wx') 撞上自己残留的 EEXIST。
    retryTransientSync(function () {
      try {
        fd = fs.openSync(tmp, 'wx');
        let off = 0;
        while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
        try { fs.fsyncSync(fd); } catch (e) { /* 某些文件系统不支持，不阻止写入 */ }
        fs.closeSync(fd);
        fd = null;
      } catch (e) {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* ignore */ } fd = null; }
        try { fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
        throw e;
      }
    }, 4, 15);
    renameWithRetrySync(tmp, file, o);
    return { ok: true, file: file, bytes: buf.length };
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* ignore */ } }
    try { retryTransientSync(function () { fs.unlinkSync(tmp); }, 3, 10); } catch (e2) { /* ignore */ }
    // 保留错误码（旧实现丢失 code，调用方/测试无法区分瞬时占用与真实错误）
    return { ok: false, code: (e && e.code) || null, error: e && e.message ? e.message : String(e) };
  }
}

function atomicWriteJson(file, value, opts) {
  return atomicWriteFileSync(file, JSON.stringify(value, null, 2), opts);
}

function readJsonState(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      return { exists: false, value: null, raw: null, rev: null, parseError: false, error: null };
    }
    return { exists: true, value: null, raw: null, rev: null, parseError: true, error: e && e.message ? e.message : String(e) };
  }
  const raw = buf.toString('utf8');
  let text = raw;
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rev = crypto.createHash('sha256').update(buf).digest('hex');
  let value = null, parseError = false;
  try { value = JSON.parse(text); } catch (e) { parseError = true; }
  return { exists: true, value: value, raw: raw, rev: rev, parseError: parseError, error: parseError ? 'invalid JSON' : null };
}

function runMutation(file, mutator, o) {
  const cur = readJsonState(file);
  if (o.expectedRev !== undefined && cur.rev !== o.expectedRev) {
    return { ok: false, code: 'CAS_CONFLICT', error: '状态文件版本已变化：' + file, rev: cur.rev };
  }
  if (cur.parseError && !o.allowCorrupt) {
    return { ok: false, code: 'CORRUPT', error: '状态文件无法解析（拒绝覆盖）：' + file, rev: cur.rev };
  }
  const meta = {
    exists: cur.exists, raw: cur.raw, rev: cur.rev, parseError: cur.parseError,
    file: file,
  };
  let out;
  try {
    out = mutator(cur.exists ? cur.value : null, meta);
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
  if (out && out.skip) {
    return { ok: true, skipped: true, value: cur.value, result: out.result, wrote: false, rev: cur.rev };
  }
  if (out === DELETE || (out && out.value === DELETE)) {
    try {
      retryTransientSync(function () { fs.unlinkSync(file); }, 4, 10);
    } catch (e) {
      if (!e || e.code !== 'ENOENT') return { ok: false, code: (e && e.code) || null, error: e && e.message ? e.message : String(e) };
    }
    return { ok: true, deleted: true, value: null, result: out && out.result, wrote: true, rev: null };
  }
  const next = (out && Object.prototype.hasOwnProperty.call(out, 'value')) ? out.value : out;
  const w = atomicWriteJson(file, next, o);
  if (!w.ok) return { ok: false, error: w.error };
  const after = readJsonState(file);
  return {
    ok: true, value: next, result: out && out.result, wrote: true,
    rev: after.rev, skipped: false, deleted: false,
  };
}

function mutateJsonSync(file, mutator, opts) {
  const o = normOpts(opts);
  try {
    return withLockSync(file, function () { return runMutation(file, mutator, o); }, o);
  } catch (e) {
    return { ok: false, code: e && e.code ? e.code : 'LOCK_ERROR', error: e && e.message ? e.message : String(e) };
  }
}

async function mutateJson(file, mutator, opts) {
  const o = normOpts(opts);
  try {
    return await withLock(file, async function () { return runMutation(file, mutator, o); }, o);
  } catch (e) {
    return { ok: false, code: e && e.code ? e.code : 'LOCK_ERROR', error: e && e.message ? e.message : String(e) };
  }
}

function appendLineLocked(file, line, opts) {
  return withLockSync(file, function () {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const s = String(line);
    retryTransientSync(function () {
      fs.appendFileSync(file, s.endsWith('\n') ? s : s + '\n', 'utf8');
    }, 4, 10);
    return true;
  }, opts);
}

module.exports = {
  DELETE,
  DEFAULTS,
  lockPathFor,
  withLockSync,
  withLock,
  renameWithRetrySync,
  atomicWriteFileSync,
  atomicWriteJson,
  readJsonState,
  mutateJsonSync,
  mutateJson,
  appendLineLocked,
  // 测试用：当前进程可重入表状态
  _heldSync: heldSync,
  _heldAsync: heldAsync,
};
