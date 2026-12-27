// lib/mcp/ledger.js — MCP 会话内路径账本（R2 / L2 前半）
//
// 目的：破坏性工具只接受**本 MCP 会话**里由 disk_scan / disk_report / disk_organize plan /
// disk_dedup scan / disk_recycle list 实际返回过的路径/键。即使某个路径碰巧在报告白名单里，
// 只要不是本会话见过的（例如跨会话、模型自行编造/拼接的路径），也在进入执行器前被拒绝。
//
// 边界：
//   · 账本挂在 server.js 的 session 对象上（Map，LRU 上限），不落盘、不跨连接；
//   · 只存规范化路径键（token.normalizePaths：/→\、去尾斜杠、小写），不存文件内容；
//   · 不是替代 guard/白名单/token：它约束的是“路径来源”，三者叠加使用
//     （validate 白名单与 guard 仍先/同时生效；token 仍绑定 payload/报告/会话）。
'use strict';
const token = require('./token.js');

const MAX_ENTRIES = 50000;

function bucket(session, create) {
  if (!session) return null;
  if (!(session.seenPaths instanceof Map)) {
    if (!create) return null;
    session.seenPaths = new Map();
  }
  return session.seenPaths;
}

function normOne(p) {
  const a = token.normalizePaths([p]);
  return a.length ? a[0] : '';
}

// 登记一批路径；返回新增条数。超过上限时按插入顺序淘汰最旧项（Map 天然 LRU）。
function add(session, paths) {
  const b = bucket(session, true);
  if (!b) return 0;
  let added = 0;
  for (const p of (Array.isArray(paths) ? paths : [paths])) {
    const k = normOne(p);
    if (!k) continue;
    if (b.has(k)) { b.delete(k); b.set(k, Date.now()); continue; }
    b.set(k, Date.now());
    added++;
    if (b.size > MAX_ENTRIES) b.delete(b.keys().next().value);
  }
  return added;
}

// 返回不在本会话账本中的规范化路径（空数组=全部见过）
function missing(session, paths) {
  const b = bucket(session, false);
  const out = [];
  const seen = new Set();
  for (const k of token.normalizePaths(paths)) {
    if (seen.has(k)) continue;
    seen.add(k);
    if (!b || !b.has(k)) out.push(k);
  }
  return out;
}

function has(session, p) {
  return missing(session, [p]).length === 0;
}

// 从报告快照里登记所有可清理/可整理候选路径（scan 写出的报告或 disk_report 读到的报告）。
function registerReport(session, rep) {
  if (!session || !rep || typeof rep !== 'object') return 0;
  const list = [];
  const push = function (p) { if (typeof p === 'string' && p.trim()) list.push(p); };
  for (const s of (rep.suggestions || [])) {
    if (!s || typeof s !== 'object') continue;
    for (const p of (s.paths || [])) push(p);
    for (const it of (s.items || [])) { if (it && typeof it === 'object') push(it.path); }
    for (const g of (s.groups || [])) {
      if (!g || typeof g !== 'object') continue;
      push(g.keep);
      for (const p of (g.removable || [])) push(p);
      for (const f of (g.files || [])) push(f && typeof f === 'object' ? f.path : f);
    }
  }
  for (const p of (rep.emptyDirSample || [])) push(p);
  for (const c of (rep.organizeCandidates || [])) { if (c && typeof c === 'object') push(c.path); }
  return add(session, list);
}

function registerGroups(session, groups) {
  const list = [];
  for (const g of (Array.isArray(groups) ? groups : [])) {
    for (const f of ((g && g.files) || [])) {
      list.push(f && typeof f === 'object' ? f.path : f);
    }
  }
  return add(session, list);
}

function registerOrganizeItems(session, items) {
  const list = [];
  for (const it of (Array.isArray(items) ? items : [])) {
    if (!it || typeof it !== 'object') continue;
    if (it.src) list.push(it.src);
    if (it.dst) list.push(it.dst);
  }
  return add(session, list);
}

function registerRecycleItems(session, items) {
  const list = [];
  for (const it of (Array.isArray(items) ? items : [])) {
    if (!it || typeof it !== 'object') continue;
    if (it.key) list.push(it.key);
    if (it.originalPath) list.push(it.originalPath);
  }
  return add(session, list);
}

// 登记一批由服务端 validate 解析出的具体候选路径（v0.12：olderThan 展开的结果）。
// 与 registerReport 的区别：这些不是报告里的原始候选，而是服务端按年龄门槛展开后返回给
// 调用方的路径；登记后 confirm 调用的 ledger 校验才能放行。
function registerPaths(session, paths) {
  return add(session, Array.isArray(paths) ? paths : [paths]);
}

module.exports = {
  MAX_ENTRIES,
  add,
  missing,
  has,
  registerReport,
  registerGroups,
  registerOrganizeItems,
  registerRecycleItems,
  registerPaths,
};
