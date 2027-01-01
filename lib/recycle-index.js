// lib/recycle-index.js — 本工具清理项恢复索引（D 整改）
//
// 背景：回收站恢复列表过去只从 audit.jsonl 的 paths 反推“哪些项是本工具清理的”。
// 审计会按 retention.auditLines 轮转，转掉之后刚清理的项就从恢复列表消失（失证）。
// 这里维护一份独立的、带锁原子写的恢复索引（只记录可核实的成功移入项与回收 key），
// 与审计互为冗余：审计被轮转/写失败后，仍能按原路径/key 匹配本工具清理过的项目。
// 注意：索引不是审计的替代品；审计写入失败仍由 clean 返回 auditFailed 如实上报。
'use strict';
const path = require('path');
const guard = require('./guard.js');
const audit = require('./audit.js');
const statefile = require('./statefile.js');

const MAX_INDEX_ENTRIES = 5000;
function low(s) { return String(s || '').toLowerCase(); }
function indexFile() { return path.join(audit.dskDir(), 'recycle-index.json'); }

function normalize(raw) {
  const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
  const out = [];
  for (const e of arr) {
    if (!e || typeof e !== 'object') continue;
    const originalPath = String(e.originalPath || e.path || '');
    const key = String(e.key || '');
    if (!originalPath || !key) continue;
    out.push({
      key: key,
      originalPath: originalPath,
      size: Number(e.size || e.bytes || 0) || 0,
      at: String(e.at || ''),
    });
  }
  return { at: (raw && typeof raw === 'object' && raw.at) ? raw.at : null, entries: out };
}

function readIndex() {
  return normalize(audit.readJson(indexFile()));
}

// 记录成功移入回收站的项（只接受带确认 key 的项；失败/未知项不会调用这里）。
function recordMoved(items) {
  const now = new Date().toISOString();
  const incoming = [];
  for (const it of (Array.isArray(items) ? items : [])) {
    if (!it) continue;
    const key = String(it.key || it.recoveryKey || '');
    const originalPath = String(it.originalPath || it.path || '');
    if (!key || !originalPath) continue;
    incoming.push({ key: key, originalPath: originalPath, size: Number(it.size || it.bytes || 0) || 0, at: String(it.at || now) });
  }
  if (!incoming.length) return { ok: true, count: 0, file: indexFile() };
  const r = statefile.mutateJsonSync(indexFile(), function (current) {
    const cur = normalize(current).entries;
    const byPath = new Map();
    for (const e of cur) byPath.set(low(e.originalPath), e);
    for (const e of incoming) byPath.set(low(e.originalPath), e);
    const merged = Array.from(byPath.values());
    const kept = merged.slice(-MAX_INDEX_ENTRIES);
    return { value: { at: now, entries: kept, truncated: merged.length > kept.length || undefined }, result: { count: kept.length } };
  }, { timeoutMs: 30000 });
  if (!r.ok) return { ok: false, error: r.error || 'recycle-index 写入失败', file: indexFile() };
  return { ok: true, count: (r.result && r.result.count) || 0, file: indexFile() };
}

// 恢复成功后移除对应索引项（按恢复结果里的 key 或 restoredTo 路径匹配）。
function forgetRestored(results) {
  const keys = new Set();
  const paths = new Set();
  for (const r of (Array.isArray(results) ? results : [])) {
    if (!r || !r.ok) continue;
    if (r.key) keys.add(low(r.key));
    if (r.restoredTo) paths.add(guard.canonKey(r.restoredTo));
  }
  if (!keys.size && !paths.size) return { ok: true, removed: 0 };
  const out = { removed: 0 };
  const w = statefile.mutateJsonSync(indexFile(), function (current, meta) {
    if (!meta.exists) return { skip: true, result: { removed: 0 } };
    const entries = normalize(current).entries;
    const keep = [];
    for (const e of entries) {
      const hit = keys.has(low(e.key)) || paths.has(guard.canonKey(e.originalPath));
      if (hit) out.removed++;
      else keep.push(e);
    }
    if (keep.length === 0) return { value: statefile.DELETE, result: { removed: out.removed } };
    return { value: { at: new Date().toISOString(), entries: keep }, result: { removed: out.removed } };
  }, { timeoutMs: 30000 });
  if (!w.ok) return { ok: false, removed: 0, error: w.error || 'recycle-index 更新失败' };
  return { ok: true, removed: out.removed };
}

// 审计 + 索引的并集：本工具清理过的路径 / key 集合（供 CLI/MCP/HTTP 统一匹配）。
// 注意：恢复类审计（type/action=recycle-restore）的 paths 是“恢复到的位置”、keys 是已恢复的 key，
// 不能反向把被恢复项重新当成“本工具清理过”。只采纳清理/移动类审计。
function isRestoreAudit(e) { return !!(e && (e.type === 'recycle-restore' || e.action === 'recycle-restore')); }
// 清空回收站审计写入的通配符路径（不是某个具体文件，不能拿来认领回收站条目）。
function isRecycleBinWildcard(p) { return /^\*:[\\/].*\$recycle\.bin$/i.test(String(p || '')); }
// R2（v0.25.0）：只采信“确认成功”的项——含 items 的审计只取 status==='moved'（清空回收站按 removed），
// 失败项 / error 结果 / 清空回收站通配符不再进入“本工具清理过”集合；无 items 的旧审计回退 paths（仍排除通配符）。
function cleanedPathSet() {
  const set = new Set();
  for (const e of audit.readAudit()) {
    if (!e || isRestoreAudit(e)) continue;
    if (e.result === 'error') continue;
    if (Array.isArray(e.items)) {
      for (const it of e.items) {
        if (!it || !it.path) continue;
        if (it.status !== 'moved' && it.status !== 'removed') continue;
        set.add(guard.canonKey(it.path));
      }
    } else if (Array.isArray(e.paths)) {
      for (const p of e.paths) {
        if (isRecycleBinWildcard(p)) continue;
        set.add(guard.canonKey(p));
      }
    }
  }
  for (const e of readIndex().entries) set.add(guard.canonKey(e.originalPath));
  return set;
}
function cleanedKeySet() {
  const set = new Set();
  for (const e of audit.readAudit()) {
    if (!e || isRestoreAudit(e)) continue;
    if (e.result === 'error') continue;
    if (Array.isArray(e.items)) {
      for (const it of e.items) {
        if (!it || !it.recoveryKey) continue;
        if (it.status !== 'moved' && it.status !== 'removed') continue;
        set.add(low(it.recoveryKey));
      }
    } else if (Array.isArray(e.keys)) {
      for (const k of e.keys) set.add(low(k));
    }
  }
  for (const e of readIndex().entries) set.add(low(e.key));
  return set;
}
function matchToolCleaned(all) {
  const paths = cleanedPathSet();
  const keys = cleanedKeySet();
  return (Array.isArray(all) ? all : []).filter(function (x) {
    if (!x) return false;
    if (x.originalPath && paths.has(guard.canonKey(x.originalPath))) return true;
    if (x.key && keys.has(low(x.key))) return true;
    return false;
  });
}

module.exports = {
  MAX_INDEX_ENTRIES, indexFile, normalize, readIndex, recordMoved, forgetRestored,
  cleanedPathSet, cleanedKeySet, matchToolCleaned,
};
