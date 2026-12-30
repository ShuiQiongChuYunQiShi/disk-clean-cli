// lib/oddities.js — 只读“问题文件”检测：空文件 / 不可读文件 / 失效链接
//
// 定位：给用户一个“这盘上有没有明显不对劲的文件”的只读清单，**不删除、不移动**。
// 三类都容易产生误报，所以输出只给事实（大小/时间/错误码）与提示，破坏性操作仍走
// clean 的预览→确认→回收站流程。
//
// 安全与性能约束：
//   · lstat 不跟随链接；链接只在目标不存在时报告，绝不进入目标目录；
//   · 每个目录/链接过 guard.checkDestructivePath（受保护系统树、OneDrive 云同步跳过）；
//     目录内普通文件复用已验证的父目录结论，只做廉价的词法级受保护/云同步检查；
//   · 不读文件内容：可读性用 open + 读 1 字节，空文件只看大小；
//   · 结果与遍历都设上限（maxItems/maxFiles），避免整盘无界。
'use strict';
const fs = require('fs');
const path = require('path');
const guard = require('./guard.js');
const drivesLib = require('./drives.js');

const DEFAULTS = {
  maxItems: 2000,      // 每类最多返回多少条
  maxFiles: 200000,    // 最多检查多少个文件（可读性检查需要 open，全盘量级要设上限）
  maxMs: 30000,        // 时间预算（毫秒）；真实主机逐文件 open 约 60 次/秒，20 万文件不可接受
  minAgeDays: 0,       // 空文件的最小年龄（天）；0 = 全部
};

// 常见“有意义的空文件”：默认不列入空文件候选（只是提示层，不改任何文件）。
const KEEP_EMPTY_NAMES = ['.gitkeep', '.keep', '.nomedia', '.lock', 'desktop.ini', 'thumbs.db'];

const SKIP_DIR_NAMES = ['node_modules', '.git'];

function ageDays(mtimeMs) {
  if (!Number.isFinite(mtimeMs)) return 0;
  return (Date.now() - mtimeMs) / (24 * 3600 * 1000);
}

function scan(roots, opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  const maxItems = Math.max(1, Number(o.maxItems) || DEFAULTS.maxItems);
  const maxFiles = Math.max(1, Number(o.maxFiles) || DEFAULTS.maxFiles);
  const maxMsRaw = Number(o.maxMs);
  const maxMs = Number.isFinite(maxMsRaw) && maxMsRaw >= 0 ? maxMsRaw : DEFAULTS.maxMs;
  const minAgeDays = Number.isFinite(Number(o.minAgeDays)) ? Math.max(0, Number(o.minAgeDays)) : 0;
  const shouldCancel = typeof o.shouldCancel === 'function' ? o.shouldCancel : function () { return false; };
  const t0 = Date.now();
  const rootList = (Array.isArray(roots) ? roots : [roots]).filter(Boolean)
    .map(function (r) { return drivesLib.normalizeRoot(r); });
  if (!rootList.length) return { ok: false, error: '缺少扫描根目录' };

  const out = {
    ok: true,
    roots: rootList,
    emptyFiles: [],
    unreadable: [],
    brokenLinks: [],
    counts: { emptyFiles: 0, unreadable: 0, brokenLinks: 0 },
    scanned: { dirs: 0, files: 0, links: 0 },
    truncated: false,
    timedOut: false,
    elapsedMs: 0,
  };
  const seen = new Set();
  let filesChecked = 0;
  let timedOut = false;
  function outOfTime() {
    if (timedOut) return true;
    if (Date.now() - t0 >= maxMs) {
      timedOut = true;
      out.timedOut = true;
      out.truncated = true;
      return true;
    }
    return false;
  }

  function push(bucket, item) {
    const key = String(item.path).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.counts[bucket]++;
    if (out[bucket].length >= maxItems) { out.truncated = true; return; }
    out[bucket].push(item);
  }

  function inScope(full) {
    return guard.checkDestructivePath(full, { roots: rootList }).ok;
  }
  // 目录级 guard 校验（评审 P2-6）：进入 visit(dir) 的目录已经过完整 inScope
  //（词法 + canonKey realpath + 根归属 + 受保护/云同步）。目录内的普通文件（非符号链接）
  // 不会逃出已验证的父目录，只需再做一次廉价的词法级受保护/云同步检查：
  // 旧实现每个文件都调用 checkDestructivePath → canonKey（realpathSync.native）
  // 并且每个 root 重新 canonKey，整盘量级是主要热点；普通文件重复 realpath 不增加安全性。
  function fileInScope(full) {
    return !guard.isProtectedPath(full) && !guard.isCloudSyncPath(full);
  }

  function checkFile(full, lst) {
    if (outOfTime()) return;
    if (filesChecked >= maxFiles) { out.truncated = true; return; }
    filesChecked++;
    out.scanned.files++;
    if (lst.size === 0) {
      if (minAgeDays > 0 && ageDays(lst.mtimeMs) < minAgeDays) return;
      if (KEEP_EMPTY_NAMES.indexOf(path.basename(full).toLowerCase()) >= 0) return;
      push('emptyFiles', { path: full, size: 0, mtime: new Date(lst.mtimeMs).toISOString() });
      return;
    }
    let fd = null;
    try {
      fd = fs.openSync(full, 'r');
      const buf = Buffer.allocUnsafe(1);
      fs.readSync(fd, buf, 0, 1, 0);
    } catch (e) {
      push('unreadable', { path: full, size: lst.size, code: (e && e.code) || 'UNKNOWN', error: String(e && e.message || e).slice(0, 200) });
    } finally {
      if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* ignore */ } }
    }
  }

  function visit(dir) {
    // 达到文件上限、时间预算或已取消就停止继续遍历（旧实现在 checkFile 里 return，
    // 外层循环仍然走完整棵树：上限只限制了检查数，没有限制遍历成本）。
    if (outOfTime()) return;
    if (filesChecked >= maxFiles) { out.truncated = true; return; }
    if (shouldCancel()) { out.cancelled = true; return; }
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    out.scanned.dirs++;
    for (const e of ents) {
      if (outOfTime()) return;
      if (filesChecked >= maxFiles) { out.truncated = true; return; }
      if (shouldCancel()) { out.cancelled = true; return; }
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        out.scanned.links++;
        if (!inScope(full)) continue;
        let targetOk = true;
        try { fs.realpathSync(full); } catch (err) { targetOk = false; }
        if (!targetOk) push('brokenLinks', { path: full, target: safeReadlink(full) });
        continue;
      }
      if (e.isDirectory()) {
        if (SKIP_DIR_NAMES.indexOf(e.name.toLowerCase()) >= 0) continue;
        if (!inScope(full)) continue;
        visit(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (!fileInScope(full)) continue;
      let lst;
      try { lst = fs.lstatSync(full); } catch (err) { continue; }
      checkFile(full, lst);
    }
  }

  function safeReadlink(p) {
    try { return fs.readlinkSync(p); } catch (e) { return null; }
  }

  for (const r of rootList) {
    if (outOfTime()) break;
    let st;
    try { st = fs.lstatSync(r); } catch (e) { return { ok: false, error: '扫描根不可访问：' + r + '（' + ((e && e.code) || '') + '）' }; }
    if (st.isSymbolicLink()) {
      if (!inScope(r)) continue;
      out.scanned.links++;
      let targetOk = true;
      try { fs.realpathSync(r); } catch (err) { targetOk = false; }
      if (!targetOk) push('brokenLinks', { path: r, target: safeReadlink(r) });
    } else if (st.isDirectory()) {
      if (!inScope(r)) continue;
      visit(r);
    } else if (st.isFile()) {
      if (!inScope(r)) continue;
      checkFile(r, st);
    }
  }
  out.elapsedMs = Date.now() - t0;
  out.note = '只读检测，不删除/移动任何文件。空文件常是有意义的占位（如 .gitkeep/.lock），' +
    '不可读可能只是权限不足；删除前请人工确认。' +
    (out.timedOut ? ' ⚠ 达到时间预算（' + maxMs + 'ms）提前停止，结果不完整（maxMs 可调大）。' : '');
  out.filesChecked = filesChecked;
  return out;
}

module.exports = { scan, DEFAULTS, KEEP_EMPTY_NAMES };
