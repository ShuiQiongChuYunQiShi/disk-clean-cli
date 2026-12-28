// lib/clean.js — 垃圾清理（回收站/临时缓存/空目录/重复文件/陈旧大文件）
// 安全闸门统一由 lib/guard.js 提供（单一事实源）；本模块只负责白名单校验与执行。
// 移入回收站（可恢复），回收站清空为永久删除。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { appendAudit, readJson } = require('./audit.js');
const guard = require('./guard.js');
const ageLib = require('./age.js');
const { fmtBytes } = require('./format.js');

function low(s) { return String(s || '').toLowerCase() }
function escPS(p) { return String(p).replace(/'/g, "''") }
function utf16leB64(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    bytes.push(c & 0xFF, (c >> 8) & 0xFF);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode.apply(null, bytes.slice(i, i + 8192));
  }
  return Buffer.from(bin, 'binary').toString('base64');
}

// ---------- 回收站真实规模（评审 P1-1：唯一不可逆操作必须给出真实数量） ----------
let recyclebinLib = null;
function recycleStats() {
  try {
    if (!recyclebinLib) recyclebinLib = require('./recyclebin.js');
    const items = recyclebinLib.list();
    return {
      count: items.length,
      bytes: items.reduce(function (a, x) { return a + (x.size || 0); }, 0),
      toolMatched: 0,
    };
  } catch (e) {
    return { count: null, bytes: null, error: e && e.message ? e.message : String(e) };
  }
}

// ---------- 从报告提取候选（CLI/MCP/GUI 单一实现）----------
// 旧实现三处各写一份：CLI 的 junk-temp 只查 emptyDirSample、MCP 不过滤受保护/云同步、
// GUI/CLI 上限 200/300/500 各不相同。结果：同一次清理在不同入口候选不同，且 MCP 拿到
// C:\Windows\Temp（受保护）后 clean.validate 会整批拒绝。这里统一：
//   类型语义一致 / 过滤 guard（保护段+OneDrive+roots+真实路径）/ 去重 / 上限 500。
const MAX_CLEAN_PATHS = 500;
function pathsFromReport(type, report) {
  if (!report) return [];
  const roots = (report.summary && Array.isArray(report.summary.roots)) ? report.summary.roots : [];
  const sugg = report.suggestions || [];
  let raw = [];
  if (type === 'duplicates') {
    for (const s of sugg) if (s.type === 'duplicates') for (const g of (s.groups || [])) for (const p of (g.removable || [])) raw.push(p);
  } else if (type === 'empty-dirs') {
    raw = (report.emptyDirSample || []).slice();
  } else if (type === 'junk-temp') {
    for (const s of sugg) if (s.type === 'junk-temp' && Array.isArray(s.paths) && s.paths.length) { raw = s.paths.slice(); break; }
    if (!raw.length) raw = (report.emptyDirSample || []).filter(function (p) { return guard.hasTempSegment(p); });
  } else if (type === 'stale-large') {
    for (const s of sugg) if (s.type === 'stale-large') for (const it of (s.items || [])) if (it && it.path) raw.push(it.path);
  } else if (type === 'old-files') {
    for (const s of sugg) if (s.type === 'old-files') for (const it of (s.items || [])) if (it && it.path) raw.push(it.path);
  } else {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const p of raw) {
    const s = String(p || '');
    if (!s) continue;
    const key = guard.normalizeLexical(s).toLowerCase();
    if (seen.has(key)) continue;
    if (!guard.checkDestructivePath(s, { roots: roots }).ok) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= MAX_CLEAN_PATHS) break;
  }
  return out;
}

// ---------- 年龄过滤（v0.12 --older-than）----------
// --older-than 只对这三类有意义：junk-temp 按子树年龄展开；stale-large/old-files 按文件年龄过滤。
const AGE_TYPES = ['junk-temp', 'stale-large', 'old-files'];

function parseOlderThanOpt(opts) {
  const raw = opts && opts.olderThan;
  if (raw === undefined || raw === null || raw === '') return { present: false };
  const ms = ageLib.parseDuration(String(raw));
  if (ms === null) return { present: true, error: '不支持的年龄格式：' + raw + '（示例：24h / 7d / 2w / 1y）' };
  return { present: true, ms: ms, text: String(raw) };
}

// 目录子树是否全部「足够旧」（每个条目的 mtime/birthtime 都早于 cutoff）。
// 遇新立即返回 false；跳过 junction/symlink；读失败/规模过大保守判否（错删代价更大）。
function subtreeOldEnough(dir, cutoffMs) {
  let bytes = 0;
  let visited = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let ents;
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { return { old: false, bytes: 0 }; }
    for (const en of ents) {
      visited++;
      if (visited > 500000) return { old: false, bytes: 0 };
      if (en.isSymbolicLink()) continue;
      const p = path.join(cur, en.name);
      let st;
      try { st = fs.lstatSync(p); } catch (e) { return { old: false, bytes: 0 }; }
      if (!ageLib.isOldEnough(st, cutoffMs)) return { old: false, bytes: 0 };
      if (en.isDirectory()) stack.push(p);
      else if (en.isFile()) bytes += st.size || 0;
    }
  }
  return { old: true, bytes: bytes };
}

// 按年龄展开一个 junk-temp 候选：文件直接判；目录先看整棵子树是否全旧（全旧收整个目录），
// 否则只取直接子项里满足年龄门槛的（子项目录要子树全旧才收，不递归下钻）。
function expandJunkByAge(candidate, cutoffMs) {
  const out = [];
  let st;
  try { st = fs.lstatSync(candidate); } catch (e) { return out; }
  if (st.isSymbolicLink()) return out;
  if (st.isFile()) {
    if (ageLib.isOldEnough(st, cutoffMs)) out.push({ path: candidate, bytes: st.size || 0 });
    return out;
  }
  if (!st.isDirectory()) return out;
  if (ageLib.isOldEnough(st, cutoffMs)) {
    const sub = subtreeOldEnough(candidate, cutoffMs);
    if (sub.old) { out.push({ path: candidate, bytes: sub.bytes }); return out; }
  }
  let ents;
  try { ents = fs.readdirSync(candidate, { withFileTypes: true }); } catch (e) { return out; }
  for (const en of ents) {
    if (en.isSymbolicLink()) continue;
    const p = path.join(candidate, en.name);
    let cst;
    try { cst = fs.lstatSync(p); } catch (e) { continue; }
    if (en.isDirectory()) {
      if (!ageLib.isOldEnough(cst, cutoffMs)) continue;
      const sub = subtreeOldEnough(p, cutoffMs);
      if (sub.old) out.push({ path: p, bytes: sub.bytes });
    } else if (en.isFile()) {
      if (ageLib.isOldEnough(cst, cutoffMs)) out.push({ path: p, bytes: cst.size || 0 });
    }
  }
  return out;
}

// ---------- 游标（cursor）与分页（v0.19）----------
// 候选不再在 500 项处硬截断，而是「分批 + 游标续跑」：
//   · 每批仍最多 MAX_CLEAN_PATHS（500）项——单批安全上限不变，只是可以续跑；
//   · 候选按规范化路径（小写 / 斜杠归一 / 词法归一）排序，游标编码「上一批最后一条路径」的键；
//   · 下一页取 key 严格大于游标的项——按路径而非偏移量，前一批被移走后重建计划仍指向正确位置。
const CURSOR_PREFIX = 'k1:';
const MAX_CLEAN_BATCHES = 1000;

function keyOfPath(p) { return low(guard.normalizeLexical(String(p || ''))); }

function encodeCursor(lastPath) {
  return CURSOR_PREFIX + Buffer.from(keyOfPath(lastPath), 'utf8').toString('base64');
}

function decodeCursor(cur) {
  if (cur === undefined || cur === null || cur === '') return { ok: true, key: null };
  const s = String(cur);
  if (s.indexOf(CURSOR_PREFIX) !== 0) return { ok: false, error: '无效的 cursor（应原样使用上次返回的 nextCursor）' };
  let key = '';
  try { key = Buffer.from(s.slice(CURSOR_PREFIX.length), 'base64').toString('utf8'); } catch (e) { key = ''; }
  key = low(key).replace(/\//g, '\\').replace(/[\\/]+$/, '');
  if (!key) return { ok: false, error: '无效的 cursor（应原样使用上次返回的 nextCursor）' };
  return { ok: true, key: key };
}

function parseLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, limit: MAX_CLEAN_PATHS };
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.floor(n) !== n || n <= 0) return { ok: false, error: '无效的 limit（需为正整数，最大 ' + MAX_CLEAN_PATHS + '）' };
  return { ok: true, limit: Math.min(n, MAX_CLEAN_PATHS) };
}

// 候选项：{ path, key, bytes }；bytes 为 null 表示该类型不按单条计字节（旧报告回退 items 之和）。
function sortEntries(entries) {
  entries.sort(function (a, b) { return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0); });
  return entries;
}

function finalizePlan(full, cursorKey, limit) {
  const entries = full.entries;
  let start = 0;
  if (cursorKey !== null) {
    while (start < entries.length && entries[start].key <= cursorKey) start++;
  }
  const pageEntries = entries.slice(start, start + limit);
  if (cursorKey !== null && pageEntries.length === 0) {
    return { ok: false, error: 'cursor 之后的候选为空（可能已处理完或 cursor 无效），请不带 cursor 重新开始' };
  }
  const hasMore = start + pageEntries.length < entries.length;
  const nextCursor = hasMore && pageEntries.length ? encodeCursor(pageEntries[pageEntries.length - 1].path) : null;
  const remaining = entries.length - (start + pageEntries.length);
  let estBytes;
  if (full.legacyEst !== null && full.legacyEst !== undefined) estBytes = full.legacyEst;
  else estBytes = pageEntries.reduce(function (a, e) { return a + (e.bytes || 0); }, 0);
  return Object.freeze({
    ok: true,
    type: full.type,
    cutoffMs: full.cutoffMs,
    olderThan: full.olderThan,
    paths: pageEntries.map(function (e) { return e.path; }),
    estBytes: estBytes,
    estPartial: hasMore,
    truncated: hasMore,
    nextCursor: nextCursor,
    remaining: remaining,
    totalCount: entries.length,
    cursor: cursorKey,
    itemCount: full.itemCount,
    irreversible: !!full.irreversible,
    escapedWhitelist: full.escapedWhitelist,
    note: full.note,
    entries: entries,   // 全量排序候选：供 pagePlan 切片复用（CLI --continue 不重复遍历）
  });
}

// 从已算好的全量计划切片下一批（不重新遍历磁盘 / 不重算 cutoff）。
function pagePlan(plan, opts) {
  if (!plan || !plan.ok || !Array.isArray(plan.entries)) return { ok: false, error: '无效的清理计划' };
  const o = opts || {};
  const cur = decodeCursor(o.cursor);
  if (!cur.ok) return cur;
  const lim = parseLimit(o.limit);
  if (!lim.ok) return lim;
  return finalizePlan(plan, cur.key, lim.limit);
}

function planDryRunNote(v) {
  if (v.type === 'recycle-bin') return '（dry-run 预览）' + (v.note || '清空回收站');
  return '（dry-run 预览）' + (v.olderThan ? '仅 ' + v.olderThan + ' 前：' : '') + '将清理 ' + v.paths.length + ' 个路径' +
    (v.estBytes > 0 ? '，约可释放 ' + fmtBytes(v.estBytes) : '') + '（移入回收站，可恢复）' +
    (v.truncated ? '（候选超过 ' + MAX_CLEAN_PATHS + ' 项上限，已截断' +
      (v.remaining > 0 ? '，剩余 ' + v.remaining + ' 项可用 --continue/cursor 继续' : '') + '）' : '');
}

// ---------- 校验 / 计划 ----------
// v0.19：validate 改为产出「不可变清理计划」（别名 buildPlan）：把年龄 cutoff、候选排序、
// 每批上限与 nextCursor 一次算好；执行层（execute / worker / MCP confirm）复用同一份
// cutoffMs 与候选，不再各自 Date.now() 重算展开（避免确认时阈值漂移）。
// opts：{ olderThan, cutoffMs, now, cursor, limit }；now 可注入（测试用）。
function buildPlan(type, paths, report, opts) {
  const o = opts || {};
  const err = function(msg) { return { ok: false, error: msg }; };
  const ageOpt = parseOlderThanOpt(o);
  if (ageOpt.present && ageOpt.error) return err(ageOpt.error);
  if (ageOpt.present && AGE_TYPES.indexOf(type) < 0) {
    return err('清理类型 ' + type + ' 不支持 --older-than（支持：' + AGE_TYPES.join(' / ') + '）');
  }
  const cur = decodeCursor(o.cursor);
  if (!cur.ok) return cur;
  const lim = parseLimit(o.limit);
  if (!lim.ok) return lim;
  // cutoff 只在计划生成时算一次：显式 cutoffMs（来自 token / 同一批续跑）优先，否则按 now 计算。
  let cutoffMs = null;
  if (ageOpt.present) {
    if (typeof o.cutoffMs === 'number' && Number.isFinite(o.cutoffMs)) cutoffMs = o.cutoffMs;
    else {
      const now = (typeof o.now === 'number' && Number.isFinite(o.now)) ? o.now : Date.now();
      cutoffMs = now - ageOpt.ms;
    }
  }
  const base = { type: type, cutoffMs: cutoffMs, olderThan: ageOpt.present ? ageOpt.text : undefined };

  // 清空回收站不需要扫描报告：它清的是整个回收站，不依赖任何扫描结果。
  // 早期把 report 检查放在最前面，导致新用户必须先扫一次盘才能清空回收站。
  if (type === 'recycle-bin') {
    // 无白名单可言（用户要求清空整个回收站），但必须把真实规模交给调用方展示
    const st = recycleStats();
    const note = st.count === null
      ? '将从回收站永久删除全部内容（无法枚举具体数量：' + (st.error || '未知错误') + '）'
      : '将从回收站永久删除全部 ' + st.count + ' 项' + (st.bytes ? '（约 ' + fmtBytes(st.bytes) + '）' : '') +
        '，其中包含非本工具删除的文件。此操作不可恢复。';
    return finalizePlan(Object.assign(base, {
      entries: [], legacyEst: st.bytes || 0, itemCount: st.count, irreversible: true, note: note,
    }), null, lim.limit);
  }
  if (!report) return err('未找到扫描报告（请先运行 scan）');
  const sugg = (report.suggestions || []);
  const roots = (report.summary && Array.isArray(report.summary.roots)) ? report.summary.roots : [];

  if (!Array.isArray(paths) || paths.length === 0) return err('缺少清理路径');
  if (paths.length > MAX_CLEAN_PATHS) return err('单次清理路径过多（>' + MAX_CLEAN_PATHS + '）');

  // 统一闸门：受保护路径 / 云同步 / 扫描根归属（分隔符边界由 guard.inRoots 保证）
  for (const p of paths) {
    const c = guard.checkDestructivePath(p, { roots: roots });
    if (!c.ok) return err(c.error);
  }

  if (type === 'duplicates') {
    const dupGroups = sugg.filter(function(s) { return s.type === 'duplicates' }).reduce(function(a, s) { return a.concat(s.groups || []) }, []);
    const removableSet = {};
    const approxSet = {};
    for (const g of dupGroups) {
      for (const p of (g.removable || [])) {
        if (g.approx === true) approxSet[low(p)] = 1;
        else removableSet[low(p)] = g.size;
      }
    }
    for (const p of paths) {
      if (approxSet[low(p)]) return err('路径来自近似重复组（仅头尾抽样相同，未做全量校验），拒绝清理：' + p);
      if (!removableSet[low(p)]) return err('路径不在重复文件建议清单中：' + p);
    }
    const seen = new Set();
    const entries = [];
    for (const p of paths) {
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({ path: p, key: k, bytes: removableSet[low(p)] || 0 });
    }
    return finalizePlan(Object.assign(base, { entries: sortEntries(entries), legacyEst: null }), cur.key, lim.limit);
  }

  if (type === 'empty-dirs') {
    const emptySet = {};
    for (const p of (report.emptyDirSample || [])) emptySet[low(p)] = 1;
    for (const p of paths) if (!emptySet[low(p)]) return err('路径不在空文件夹清单中：' + p);
    const seen = new Set();
    const entries = [];
    for (const p of paths) {
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({ path: p, key: k, bytes: 0 });
    }
    return finalizePlan(Object.assign(base, { entries: sortEntries(entries), legacyEst: null }), cur.key, lim.limit);
  }

  if (type === 'junk-temp') {
    // 主闸门：建议清单集合（引擎已输出 suggestions[type=junk-temp].paths）
    const tempSugg = sugg.find(function(s) { return s.type === 'junk-temp' });
    const whitelist = {};
    for (const p of ((tempSugg && tempSugg.paths) || [])) whitelist[low(p)] = 1;
    if (ageOpt.present) {
      // 年龄门槛：把候选根按子树年龄展开成具体项（文件，或「整个子树都够旧」的目录）。
      // v0.19：cutoff 来自计划快照（cutoffMs 可显式传入 / now 可注入），展开只做一次。
      const expanded = [];
      const seen = new Set();
      for (const p of paths) {
        for (const it of expandJunkByAge(p, cutoffMs)) {
          const k = keyOfPath(it.path);
          if (seen.has(k)) continue;
          seen.add(k);
          expanded.push({ path: it.path, key: k, bytes: it.bytes || 0 });
        }
      }
      if (expanded.length === 0) return err('没有超过指定年龄（' + ageOpt.text + '）的临时/缓存候选');
      // 展开项必须在白名单根目录之内（v0.13：D3DSCache / OptGuideOnDeviceModel / npm-cache 等
      // 根目录名不含 temp 段），或是白名单本身 / 精确临时段。
      const wlRoots = Object.keys(whitelist).map(function (w) { return low(guard.normalizeLexical(w)); });
      const underWhitelisted = function (p) {
        const lp = low(guard.normalizeLexical(p));
        for (const w of wlRoots) if (lp === w || lp.indexOf(w + '\\') === 0) return true;
        return false;
      };
      for (const it of expanded) {
        const c = guard.checkDestructivePath(it.path, { roots: roots });
        if (!c.ok) return err(c.error);
        const lp = low(it.path);
        if (!whitelist[lp] && !underWhitelisted(it.path) && !guard.hasTempSegment(lp)) return err('年龄展开出来的候选不在临时/缓存范围内：' + it.path);
      }
      return finalizePlan(Object.assign(base, { entries: sortEntries(expanded), legacyEst: null }), cur.key, lim.limit);
    }
    const escaped = [];
    for (const p of paths) {
      const lp = low(p);
      if (whitelist[lp]) continue;
      // 逃生通道：用户显式指定且确为临时段（精确段匹配）—— 记入审计
      if (guard.hasTempSegment(lp)) { escaped.push(p); continue; }
      return err('路径不在临时/缓存建议清单中（且非 temp/tmp/cache 等精确临时目录）：' + p);
    }
    let legacyEst = null;
    let usePathItems = false;
    const byPath = new Map();
    if (tempSugg && Array.isArray(tempSugg.pathItems) && tempSugg.pathItems.length) {
      // P1-6：estBytes 与传入的可清理 paths 同源（每个根的实际字节）；旧报告无 pathItems 时回退 items 之和
      usePathItems = true;
      for (const pi of tempSugg.pathItems) if (pi && pi.path) byPath.set(low(pi.path), pi.bytes || 0);
    } else if (tempSugg) {
      legacyEst = 0;
      for (const it of (tempSugg.items || [])) legacyEst += it.bytes || 0;
    }
    const seen = new Set();
    const entries = [];
    for (const p of paths) {
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({ path: p, key: k, bytes: usePathItems ? (byPath.get(low(p)) || 0) : null });
    }
    const full = Object.assign(base, { entries: sortEntries(entries), legacyEst: legacyEst });
    if (escaped.length > 0) full.escapedWhitelist = escaped;
    if (!tempSugg) full.note = '报告中没有 junk-temp 建议项，本次为显式指定临时目录';
    return finalizePlan(full, cur.key, lim.limit);
  }

  if (type === 'stale-large' || type === 'old-files') {
    const label = type === 'stale-large' ? '陈旧大文件' : '老旧文件';
    const items = sugg.filter(function(s) { return s.type === type }).reduce(function(a, s) { return a.concat(s.items || []) }, []);
    const set = {};
    for (const it of items) set[low(it.path)] = it.bytes || 0;
    const kept = [];
    const seen = new Set();
    for (const p of paths) {
      if (!set[low(p)]) return err('路径不在' + label + '清单中：' + p);
      let bytes = set[low(p)] || 0;
      if (cutoffMs !== null) {
        let st;
        try { st = fs.statSync(p); } catch (e) { continue; }
        if (!ageLib.isOldEnough(st, cutoffMs)) continue;
        bytes = st.size || bytes;
      }
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      kept.push({ path: p, key: k, bytes: bytes });
    }
    if (cutoffMs !== null && kept.length === 0) return err('没有超过指定年龄（' + ageOpt.text + '）的' + label + '候选');
    return finalizePlan(Object.assign(base, { entries: sortEntries(kept), legacyEst: null }), cur.key, lim.limit);
  }

  return err('未知清理类型：' + type);
}
const validate = buildPlan;

// 目录/文件的实测大小（P1-6）：v0.12 起 junk-temp 候选是根目录，旧 sizeBefore 只对文件记大小
// 导致目录型清理的 freedBytes 恒为 0。这里递归统计（跳过 symlink；上限 50 万项，超限/读失败
// 标记 complete:false，调用方据此报 freedBytesPartial，不把不完整值说成精确值）。
function measurePathBytes(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return { bytes: 0, complete: true }; }
  if (!st.isDirectory()) return { bytes: st.isFile() ? (st.size || 0) : 0, complete: true };
  let bytes = 0, visited = 0, complete = true;
  const stack = [p];
  while (stack.length) {
    const cur = stack.pop();
    let ents;
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { complete = false; continue; }
    for (const en of ents) {
      visited++;
      if (visited > 500000) return { bytes: bytes, complete: false };
      if (en.isSymbolicLink()) continue;
      const fp = path.join(cur, en.name);
      let cst;
      try { cst = fs.lstatSync(fp); } catch (e) { complete = false; continue; }
      if (cst.isDirectory()) stack.push(fp);
      else if (cst.isFile()) bytes += cst.size || 0;
    }
  }
  return { bytes: bytes, complete: complete };
}

// 清理脚本只内联短常量，路径清单走 UTF-8 JSON 临时文件：
// 500 条长路径内联进 -EncodedCommand 会超过 Windows 32767 字符命令行上限；
// 每项独立 try/catch，避免一项异常中断后续（进而把已成功项误报为 0）。
function buildRecycleScript(pathsFile) {
  return '$ErrorActionPreference="Continue"; Add-Type -AssemblyName Microsoft.VisualBasic; ' +
    '$paths = [System.IO.File]::ReadAllText(\'' + escPS(pathsFile) + '\', [System.Text.Encoding]::UTF8) | ConvertFrom-Json; ' +
    '$ok = 0; foreach ($p in $paths) { try { if (Test-Path -LiteralPath $p) { ' +
    '$i = Get-Item -LiteralPath $p -Force -ErrorAction Stop; ' +
    'if ($i -and $i.PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, "OnlyErrorDialogs", "SendToRecycleBin"); $ok++ } ' +
    'elseif ($i) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, "OnlyErrorDialogs", "SendToRecycleBin"); $ok++ } } } catch { } }; ' +
    'Write-Output ("OK " + $ok)';
}

// ---------- 执行 ----------
// opts.runPS 可注入 PowerShell 执行器（测试用；默认走真实 runPS）。注入用于在不触碰
// 真实回收站的前提下验证 partial / freedBytes 等行为契约（P2-8）。
async function execute(type, paths, report, dryRun, opts) {
  const o = opts || {};
  // v0.19：execute 复用已算好的计划（opts.plan）或按同一 opts（含 cutoffMs）重建，
  // 保证预览/确认/执行三处看到的是同一批路径与同一个年龄阈值。
  const v = (o.plan && o.plan.ok) ? o.plan : buildPlan(type, paths, report, o);
  if (!v.ok) return v;
  const runner = (typeof o.runPS === 'function') ? o.runPS : runPS;
  const pageMeta = {
    cutoffMs: v.cutoffMs,
    nextCursor: v.nextCursor || null,
    remaining: v.remaining || 0,
    totalCount: v.totalCount || 0,
    estPartial: !!v.estPartial,
    cursor: v.cursor || null,
    truncated: !!v.truncated,
  };
  if (dryRun) {
    return Object.assign({
      ok: true, dryRun: true, type: type, paths: v.paths, estBytes: v.estBytes,
      itemCount: v.itemCount, olderThan: v.olderThan, irreversible: !!v.irreversible,
      note: planDryRunNote(v),
    }, pageMeta);
  }

  try {
    if (type === 'recycle-bin') {
      const before = recycleStats();
      // fail-closed：Clear-RecycleBin 出错必须走 exit 1，不能 "OK" 假成功
      const result = runner('$ErrorActionPreference="Stop"; try { Clear-RecycleBin -Force -ErrorAction Stop; Write-Output "OK" } catch { Write-Output ("ERR " + $_.Exception.Message); exit 1 }');
      const after = recycleStats();
      const stdoutOk = /(^|\r?\n)OK\s*(\r?\n|$)/.test(result.out || '');
      const procOk = result.ok && stdoutOk;
      // 二次确认：清空后数量必须下降，且不得用"枚举失败(0 项)"当成已清空
      let succeeded = procOk;
      if (before.count !== null) {
        succeeded = procOk && (before.count === 0 || (after.count !== null && after.count < before.count));
      } else {
        succeeded = procOk && (after.count === null || after.count === 0);
      }
      const errText = String(result.err || '').trim().slice(0, 300);
      appendAudit({
        ts: new Date().toISOString(), type: type, action: 'empty-recycle-bin',
        paths: ['*:\\$RECYCLE.BIN'], freedBytes: before.bytes || 0,
        itemCount: before.count, executed: succeeded ? 1 : 0,
        result: succeeded ? 'ok' : 'error',
        detail: succeeded ? '' : (errText || ('stdout=' + String(result.out || '').slice(0, 200)))
      });
      if (!succeeded) {
        return {
          ok: false,
          error: '清空回收站失败：' + (errText || ('PowerShell 未确认完成' + (before.count !== null && after.count !== null && after.count >= before.count ? '（清空后条目数未下降）' : ''))),
          before: before.count, after: after.count, stderr: errText, stdout: String(result.out || '').slice(0, 200)
        };
      }
      return {
        ok: true, executed: 1, freedBytes: before.bytes || 0, itemCount: before.count,
        note: '回收站已清空（删除 ' + (before.count === null ? '全部内容' : before.count + ' 项') + '，永久不可恢复）'
      };
    }

    const pathsTmp = path.join(os.tmpdir(), 'dsk-clean-paths-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.json');
    // 实际释放量：执行前记录各项大小，执行后只累加“确实已不在原路径”的项。
    // 旧实现把预计值（v.estBytes）当实际值返回并写审计，用户无法核对。
    const sizeBefore = Object.create(null);
    let sizeIncomplete = false;
    for (const p of v.paths) {
      try {
        const m = measurePathBytes(p);
        sizeBefore[p] = m.bytes;
        if (!m.complete) sizeIncomplete = true;
      } catch (e) { sizeIncomplete = true; }
    }
    let result;
    try {
      fs.writeFileSync(pathsTmp, JSON.stringify(v.paths), 'utf8');
      result = runner(buildRecycleScript(pathsTmp));
    } finally {
      try { fs.unlinkSync(pathsTmp); } catch (e) { /* ignore */ }
    }
    const m = result.out.match(/OK (\d+)/);
    const executed = m ? Number(m[1]) : 0;
    let freedActual = 0;
    for (const p of Object.keys(sizeBefore)) { if (!fs.existsSync(p)) freedActual += sizeBefore[p]; }
    const errText = String(result.err || '').trim().slice(0, 300);
    // 评审 P0-4：0 项成功不得回报 ok:true（模型会据此宣布清理完成）
    const succeeded = result.ok && executed > 0;
    // 评审 B4：部分成功必须显式标记。旧实现 $ErrorActionPreference="Continue" +
    // OnlyErrorDialogs 会让"被占用/权限不足"的项静默跳过，3/5 也返回 ok:true ——
    // AI 只读 ok 就会宣布"全部清理完成"。partial 由 MCP 层转成 isError。
    const partial = succeeded && executed < v.paths.length;
    appendAudit({
      ts: new Date().toISOString(), type: type, action: 'move-to-recycle-bin',
      paths: v.paths, freedBytes: freedActual, freedBytesPartial: sizeIncomplete || undefined, executed: executed,
      result: succeeded ? (partial ? 'partial' : 'ok') : 'error',
      olderThan: v.olderThan || undefined,
      cutoffMs: (typeof v.cutoffMs === 'number') ? v.cutoffMs : undefined,
      cursor: v.cursor || undefined,
      detail: succeeded ? (partial ? ('仅 ' + executed + '/' + v.paths.length + ' 成功') : '') : (errText || ('executed=0 of ' + v.paths.length))
    });
    if (!succeeded) {
      return {
        ok: false,
        error: '没有文件被移入回收站（0/' + v.paths.length + '）：' +
          (errText || '目标可能已不存在、被占用或权限不足'),
        executed: executed, total: v.paths.length, stderr: errText
      };
    }
    return Object.assign({
      ok: true, partial: partial, executed: executed, total: v.paths.length,
      // freedBytes 是实测（仅成功移走的项），estBytes 是预览时的估计，两者都可展示。
      freedBytes: freedActual, freedBytesPartial: sizeIncomplete || undefined, estBytes: v.estBytes,
      escapedWhitelist: v.escapedWhitelist,
      note: partial
        ? ('仅 ' + executed + '/' + v.paths.length + ' 项移入回收站，其余 ' + (v.paths.length - executed) + ' 项失败（可能被占用或权限不足），未全部完成')
        : ('已移入回收站 ' + executed + '/' + v.paths.length + ' 项')
    }, pageMeta);
  } catch (e) {
    return { ok: false, error: '执行失败：' + (e && e.message ? e.message : String(e)) };
  }
}

function runPS(script) {
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', utf16leB64(script)], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 1 << 20, windowsHide: true
    });
    const out = (r.stdout || '').toString('utf8');
    const err = (r.stderr || '').toString('utf8');
    return { ok: r.status === 0, out: out, err: err };
  } catch (e) {
    return { ok: false, out: '', err: e && e.message ? e.message : String(e) };
  }
}

module.exports = {
  validate, buildPlan, pagePlan, encodeCursor, decodeCursor, planDryRunNote,
  execute, runPS, fmtBytes, low, recycleStats, pathsFromReport, buildRecycleScript,
  MAX_CLEAN_PATHS, MAX_CLEAN_BATCHES, AGE_TYPES, parseOlderThanOpt, subtreeOldEnough,
  expandJunkByAge, measurePathBytes,
};
