// lib/safety.js — 对象级 / 子树级统一执行前校验（A 整改）
//
// 为什么独立成模块：clean / engine / 三端入口各自判断“能不能动这个目录”正是 A1/A2 的成因。
// 这里统一回答三个问题：
//   1) 这个路径本身是否被否决（受保护 / 云同步 / 扫描范围外 / 只读保留对象 / 扫描排除项）；
//   2) 这个目录的**整棵子树**是否完全可证明安全（无否决项、无联接/符号链接、全部可读、未超限）；
//   3) 这个对象的身份指纹（执行前复核预览是否还指向同一对象，B 整改复用）。
// 复用 lib/guard.js（系统/云/根）与 lib/rules.js（只读保留规则），不新增第二份名单。
'use strict';
const fs = require('fs');
const path = require('path');
const guard = require('./guard.js');
const rules = require('./rules.js');

const MAX_SUBTREE_ENTRIES = 500000;

function low(p) { return String(p || '').toLowerCase(); }
// R9（v0.31.0）：统一委托 guard.normKey（单一实现）。
function normKey(p) {
  return guard.normKey(p);
}
function sameOrUnder(childKey, parentKey) {
  if (!childKey || !parentKey) return false;
  if (childKey === parentKey) return true;
  return childKey.indexOf(parentKey + '\\') === 0 || childKey.indexOf(parentKey + '/') === 0;
}
function normalizeExcludes(excludes) {
  const out = [];
  for (const e of (Array.isArray(excludes) ? excludes : [])) {
    const k = normKey(e);
    if (k && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

function normRoot(k) {
  return String(k || '').toLowerCase().replace(/[\\/]+$/, '');
}
function inRootKeys(lowerKey, rootKeys) {
  if (!lowerKey || !Array.isArray(rootKeys)) return false;
  for (const root of rootKeys) {
    if (!root) continue;
    if (lowerKey === root || lowerKey.indexOf(root + '\\') === 0 || lowerKey.indexOf(root + '/') === 0) return true;
  }
  return false;
}

// 上下文：roots（扫描根，空则调用方必须另行拒绝）、excludes（扫描排除/用户保留前缀）
// 性能：normRoots/canonRoots 只在这里计算一次；checkPath 不再对每个文件重复 realpath 所有根
//（quick 模式 35 个垃圾根 × 1 万文件曾被放大成 70 万次 realpath，预览/清理空转数分钟）。
function makeContext(opts) {
  const o = opts || {};
  const roots = Array.isArray(o.roots) ? o.roots.filter(Boolean) : [];
  return {
    roots: roots,
    normRoots: roots.map(function (r) { return normRoot(guard.normalizeLexical(r)); }).filter(Boolean),
    excludes: normalizeExcludes(o.excludes),
    canonRoots: roots.map(function (r) { return normRoot(guard.canonKey(r)); }).filter(Boolean),
  };
}

// 单路径否决判定。isFile: true 文件 / false 目录 / undefined 未知（两者都查）
function checkPath(p, ctx, isFile) {
  const raw = String(p || '');
  if (!raw) return { denied: true, kind: 'empty', reason: '空路径' };
  const lp = guard.normalizeLexical(raw).toLowerCase();
  if (!lp) return { denied: true, kind: 'empty', reason: '空路径' };
  if (guard.isProtectedPath(lp)) return { denied: true, kind: 'protected', reason: '拒绝操作受保护的系统路径：' + raw };
  if (guard.isCloudSyncPath(lp)) return { denied: true, kind: 'cloud', reason: '拒绝操作 OneDrive 云同步文件（删除会同步影响云端）：' + raw };
  const canon = guard.canonKey(raw);
  if (canon && canon !== lp) {
    if (guard.isProtectedPath(canon)) return { denied: true, kind: 'protected', reason: '拒绝操作受保护的系统路径（真实路径）：' + raw };
    if (guard.isCloudSyncPath(canon)) return { denied: true, kind: 'cloud', reason: '拒绝操作 OneDrive 云同步文件（真实路径）：' + raw };
  }
  if (ctx && ctx.normRoots && ctx.normRoots.length) {
    if (!inRootKeys(lp, ctx.normRoots)) {
      return { denied: true, kind: 'outside-roots', reason: '路径不在扫描范围内：' + raw };
    }
    if (canon && !inRootKeys(canon, ctx.canonRoots)) {
      return { denied: true, kind: 'outside-roots', reason: '路径不在扫描范围内：' + raw };
    }
  }
  if (ctx && ctx.excludes && ctx.excludes.length) {
    const key = lp.replace(/[\\/]+$/, '');
    for (const ex of ctx.excludes) {
      if (sameOrUnder(key, ex) || (canon && sameOrUnder(canon, ex))) {
        return { denied: true, kind: 'excluded', reason: '路径位于扫描排除/保留范围：' + ex + '（' + raw + '）' };
      }
    }
  }
  const ro = rules.readonlyInfoForPath(raw, isFile);
  if (ro) {
    return { denied: true, kind: 'readonly', reason: '只读保留对象（' + ro.label + '）：' + raw };
  }
  // A 整改：备份/复制/归档目录树（如完整用户目录备份）保守否决，避免整树误处理
  if (rules.isBackupTreePath(raw, isFile)) {
    return { denied: true, kind: 'backup', reason: '路径位于备份/归档目录树（保守保留）：' + raw };
  }
  return { denied: false, kind: null, reason: null };
}

// 检查一个目录的整棵子树是否可证明安全。
// 返回：{ safe, reason, entries, files, bytes, maxMtimeMs, complete }
// 任何否决项 / 符号链接·联接点 / 读失败 / 超限 → safe:false（宁拒绝，不整目录处理）。
function inspectDirectory(dir, ctx) {
  let lst;
  try { lst = fs.lstatSync(dir); }
  catch (e) { return { safe: false, reason: '无法读取目录状态：' + ((e && e.code) || (e && e.message) || e), entries: 0, files: 0, bytes: 0, maxMtimeMs: 0, complete: false }; }
  if (lst.isSymbolicLink()) return { safe: false, reason: '目录本身是符号链接/联接点，无法证明不会越界：' + dir, entries: 0, files: 0, bytes: 0, maxMtimeMs: 0, complete: false };
  if (!lst.isDirectory()) return { safe: false, reason: '不是普通目录：' + dir, entries: 0, files: 0, bytes: 0, maxMtimeMs: 0, complete: false };
  let entries = 0, files = 0, bytes = 0, maxMtimeMs = Number(lst.mtimeMs) || 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let ents;
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); }
    catch (e) { return { safe: false, reason: '目录内容无法读取（无法证明范围完整）：' + cur, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false }; }
    for (const en of ents) {
      entries++;
      if (entries > MAX_SUBTREE_ENTRIES) return { safe: false, reason: '目录子树超过 ' + MAX_SUBTREE_ENTRIES + ' 项，无法证明完整范围：' + dir, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false };
      const fp = path.join(cur, en.name);
      if (en.isSymbolicLink()) return { safe: false, reason: '目录包含符号链接/联接点（无法证明不会越界）：' + fp, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false };
      let st;
      try { st = fs.lstatSync(fp); }
      catch (e) { return { safe: false, reason: '目录项状态无法读取：' + fp, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false }; }
      if (st.isSymbolicLink()) return { safe: false, reason: '目录包含符号链接/联接点（无法证明不会越界）：' + fp, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false };
      const isDir = st.isDirectory();
      const isFile = st.isFile();
      if (!isDir && !isFile) return { safe: false, reason: '目录包含非常规对象（无法证明安全）：' + fp, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false };
      const denied = checkPath(fp, ctx, isFile);
      if (denied.denied) {
        return { safe: false, reason: '目录包含' + denied.reason, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: false, deniedPath: fp, deniedKind: denied.kind };
      }
      const mt = Number(st.mtimeMs);
      if (Number.isFinite(mt) && mt > maxMtimeMs) maxMtimeMs = mt;
      if (isDir) stack.push(fp);
      else { files++; bytes += Number(st.size) || 0; }
    }
  }
  return { safe: true, reason: null, entries: entries, files: files, bytes: bytes, maxMtimeMs: maxMtimeMs, complete: true };
}

// 身份指纹：执行前复核对象是否仍是预览时那个对象。
// 返回 { ok, kind, ...fields }；不存在/不可读 → ok:false（调用方决定视作变化）。
function pathIdentity(p, opts) {
  const o = opts || {};
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return { ok: false, missing: true, error: (e && e.code) || (e && e.message) || String(e) }; }
  if (st.isSymbolicLink()) return { ok: false, error: 'symlink' };
  if (st.isFile()) {
    const id = { ok: true, kind: 'file', size: Number(st.size) || 0, mtimeMs: Number(st.mtimeMs) || 0 };
    if (o.digest) {
      // v0.41.0：流式哈希（1MB 缓冲 readSync），不再 readFileSync 整个文件——
      // >2GiB 文件在旧实现会抛 ERR_FS_FILE_TOO_LARGE，把可校验对象变成“不可读”。
      let fd = null;
      try {
        const crypto = require('crypto');
        const hash = crypto.createHash('sha256');
        const buf = Buffer.allocUnsafe(1024 * 1024);
        fd = fs.openSync(p, 'r');
        let n;
        while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
        id.digest = hash.digest('hex');
      } catch (e) {
        return { ok: false, error: '不可读：' + ((e && e.code) || e.message) };
      } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
      }
    }
    return id;
  }
  if (st.isDirectory()) {
    if (o.emptyDir) {
      let ents;
      try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { return { ok: false, error: '不可读：' + ((e && e.code) || e.message) }; }
      if (ents.length !== 0) return { ok: false, changed: true, error: '目录已非空（含 ' + ents.length + ' 项）' };
      return { ok: true, kind: 'dir', empty: true, mtimeMs: Number(st.mtimeMs) || 0 };
    }
    const info = inspectDirectory(p, o.ctx || makeContext({}));
    if (!info.complete) return { ok: false, error: info.reason || '目录不可完整检查' };
    return { ok: true, kind: 'dir', entries: info.entries, files: info.files, bytes: info.bytes, maxMtimeMs: info.maxMtimeMs };
  }
  return { ok: false, error: '非常规对象' };
}

function identityKey(id) {
  if (!id || typeof id !== 'object') return 'invalid';
  if (id.kind === 'file') return 'f:' + id.size + ':' + id.mtimeMs + (id.digest ? ':' + id.digest : '');
  if (id.kind === 'dir') return 'd:' + (id.empty ? 'e' : [id.entries, id.files, id.bytes, Math.round(id.maxMtimeMs)].join(','));
  return 'x';
}

module.exports = {
  MAX_SUBTREE_ENTRIES,
  normKey, sameOrUnder, normalizeExcludes, makeContext,
  checkPath, inspectDirectory, pathIdentity, identityKey,
};
