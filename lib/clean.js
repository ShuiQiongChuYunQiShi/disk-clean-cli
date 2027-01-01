// lib/clean.js — 垃圾清理（回收站/临时缓存/空目录/重复文件/陈旧大文件）
// 安全闸门统一由 lib/guard.js / lib/rules.js / lib/safety.js 提供；本模块只负责白名单校验与执行。
// 移入回收站（可恢复），回收站清空为永久删除。
//
// A 整改（保留文件保护）：任何候选（含祖先目录、年龄展开、显式传参）在执行前都经
//   lib/safety.js 做对象级 + 整子树校验；包含保留/排除/只读/受保护/云同步/联接点的目录
//   一律拒绝整目录操作并说明原因；旧报告缺 summary.excludes 时不允许整目录处理。
// B 整改（确认对象绑定）：计划记录每个候选的对象身份（文件大小+mtime、重复件内容摘要、
//   空目录状态、目录子树签名、回收站快照指纹），执行前重新核验；任何变化 → 零写入、
//   要求重新预览；回收站不可逆动作范围无法核实/内容变化 → 拒绝执行。
// C 整改（结果与空间可核对）：逐项状态/原因/恢复键写入返回与审计；区分预估、原路径
//   消失的逻辑大小、确认移入回收站的量和同卷可用空间前后差（无法测量时明确 unknown）；
//   去除无路径循环的假成功；审计写入失败如实上报。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { appendAudit, readJson } = require('./audit.js');
const guard = require('./guard.js');
const ageLib = require('./age.js');
const safety = require('./safety.js');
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
function recycleLister(o) {
  if (o && typeof o.recycleList === 'function') return o.recycleList;
  return function defaultRecycleList() { return require('./recyclebin.js').list(); };
}
function snapshotRecycle(o) {
  const lister = recycleLister(o);
  let items;
  try { items = lister(); }
  catch (e) { return { ok: false, error: (e && e.message) || String(e), count: null, bytes: null }; }
  if (!Array.isArray(items)) return { ok: false, error: '回收站枚举结果无效', count: null, bytes: null };
  // 回收站按 SID 分桶；Clear-RecycleBin 只清当前用户。默认只统计当前用户 SID 的条目
  //（条目无 sid 时保留以兼容 Shell fallback 与测试替身）。o.currentSid 可注入。
  let currentSid = null;
  if (o && typeof o.currentSid === 'string' && o.currentSid) currentSid = o.currentSid;
  else if (!(o && o.currentSid === null)) {
    try { currentSid = require('./recyclebin.js').currentUserSid(); } catch (e) { currentSid = null; }
  }
  const scoped = currentSid
    ? items.filter(function (it) { return !it || !it.sid || String(it.sid).toLowerCase() === String(currentSid).toLowerCase(); })
    : items;
  const norm = scoped.map(function (it) {
    return {
      key: String((it && it.key) || ''),
      size: Number(it && it.size) || 0,
      originalPath: String((it && it.originalPath) || ''),
    };
  }).sort(function (a, b) { return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0); });
  const keysHash = crypto.createHash('sha256')
    .update(JSON.stringify(norm.map(function (x) { return [x.key, x.size, x.originalPath]; })))
    .digest('hex');
  return {
    ok: true,
    items: norm,
    count: norm.length,
    bytes: norm.reduce(function (a, x) { return a + (x.size || 0); }, 0),
    keysHash: keysHash,
  };
}
function recycleStats(o) {
  const s = snapshotRecycle(o);
  if (!s.ok) return { count: null, bytes: null, error: s.error };
  return { count: s.count, bytes: s.bytes, toolMatched: 0, keysHash: s.keysHash };
}

// ---------- 报告安全元数据 ----------
// 新报告 summary.excludes 恒为数组（即使空）；缺失该字段即旧报告：不允许整目录处理。
function reportMeta(report) {
  const sum = (report && report.summary) || {};
  const hasExcludes = Array.isArray(sum.excludes);
  const roots = Array.isArray(sum.roots) ? sum.roots.filter(Boolean) : [];
  return {
    roots: roots,
    hasExcludes: hasExcludes,
    excludes: hasExcludes ? sum.excludes : [],
    legacy: !hasExcludes,
  };
}
function safetyCtxFor(report) {
  const m = reportMeta(report);
  return { ctx: safety.makeContext({ roots: m.roots, excludes: m.excludes }), meta: m };
}

// ---------- 从报告提取候选（CLI/MCP/GUI 单一实现）----------
// 统一过滤：guard（保护段+OneDrive+roots+真实路径）/ 扫描排除 / 只读保留对象 / 去重。
// A 整改：不再在 500 项处静默截断——分页由 buildPlan 负责，候选不会在上游丢失。
const MAX_CLEAN_PATHS = 500;      // 单批（单页）上限
const MAX_CLEAN_INPUT = 200000;   // 报告候选读取安全上限（超出显式标记 truncated）
const MAX_CLEAN_BATCHES = 1000;
function pathsFromReport(type, report) {
  if (!report) return [];
  const { ctx } = safetyCtxFor(report);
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
    const chk = safety.checkPath(s, ctx);
    if (chk.denied) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= MAX_CLEAN_INPUT) break;
  }
  return out;
}

// ---------- 年龄过滤（v0.12 --older-than）----------
const AGE_TYPES = ['junk-temp', 'stale-large', 'old-files'];

function parseOlderThanOpt(opts) {
  const raw = opts && opts.olderThan;
  if (raw === undefined || raw === null || raw === '') return { present: false };
  const ms = ageLib.parseDuration(String(raw));
  if (ms === null) return { present: true, error: '不支持的年龄格式：' + raw + '（示例：24h / 7d / 2w / 1y）' };
  return { present: true, ms: ms, text: String(raw) };
}

// 目录子树是否全部「足够旧」且可证明安全（每个条目的 mtime/birthtime 都早于 cutoff）。
// A 整改：子树内出现否决项（保留/排除/只读/受保护/云同步）或联接点/读失败/规模过大 → 判否，
// 不把包含保留项的祖先目录整收。
function subtreeOldEnough(dir, cutoffMs, opts) {
  const ctx = (opts && opts.ctx) || safety.makeContext({});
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
      if (en.isSymbolicLink()) return { old: false, bytes: 0 };
      const p = path.join(cur, en.name);
      let st;
      try { st = fs.lstatSync(p); } catch (e) { return { old: false, bytes: 0 }; }
      if (st.isSymbolicLink()) return { old: false, bytes: 0 };
      const isDir = st.isDirectory();
      const isFile = st.isFile();
      if (!isDir && !isFile) return { old: false, bytes: 0 };
      if (safety.checkPath(p, ctx, isFile).denied) return { old: false, bytes: 0 };
      if (!ageLib.isOldEnough(st, cutoffMs)) return { old: false, bytes: 0 };
      if (isDir) stack.push(p);
      else bytes += st.size || 0;
    }
  }
  return { old: true, bytes: bytes };
}

// 按年龄展开一个 junk-temp 候选：文件直接判；目录先看整棵子树是否全旧且安全（全收），
// 否则只取直接子项里满足年龄门槛且通过安全校验的（子项目录要子树全旧且安全才收）。
function expandJunkByAge(candidate, cutoffMs, opts) {
  const ctx = (opts && opts.ctx) || safety.makeContext({});
  const out = [];
  let st;
  try { st = fs.lstatSync(candidate); } catch (e) { return out; }
  if (st.isSymbolicLink()) return out;
  if (st.isFile()) {
    if (safety.checkPath(candidate, ctx, true).denied) return out;
    if (ageLib.isOldEnough(st, cutoffMs)) out.push({ path: candidate, bytes: st.size || 0 });
    return out;
  }
  if (!st.isDirectory()) return out;
  if (safety.checkPath(candidate, ctx, false).denied) return out;
  if (ageLib.isOldEnough(st, cutoffMs)) {
    const sub = subtreeOldEnough(candidate, cutoffMs, { ctx: ctx });
    if (sub.old) { out.push({ path: candidate, bytes: sub.bytes }); return out; }
  }
  let ents;
  try { ents = fs.readdirSync(candidate, { withFileTypes: true }); } catch (e) { return out; }
  for (const en of ents) {
    if (en.isSymbolicLink()) continue;
    const p = path.join(candidate, en.name);
    let cst;
    try { cst = fs.lstatSync(p); } catch (e) { continue; }
    if (cst.isSymbolicLink()) continue;
    if (en.isDirectory()) {
      if (safety.checkPath(p, ctx, false).denied) continue;
      if (!ageLib.isOldEnough(cst, cutoffMs)) continue;
      const sub = subtreeOldEnough(p, cutoffMs, { ctx: ctx });
      if (sub.old) out.push({ path: p, bytes: sub.bytes });
    } else if (en.isFile()) {
      if (safety.checkPath(p, ctx, true).denied) continue;
      if (ageLib.isOldEnough(cst, cutoffMs)) out.push({ path: p, bytes: cst.size || 0 });
    }
  }
  return out;
}

// ---------- 游标（cursor）与分页 ----------
const CURSOR_PREFIX = 'k1:';
function keyOfPath(p) { return low(guard.normalizeLexical(String(p || ''))).replace(/[\\/]+$/, ''); }
function encodeCursor(lastPath, extra) {
  const key = keyOfPath(lastPath);
  // B 整改：游标内嵌截止时刻，保证异进程/跨页重建计划时年龄阈值不漂移（固定时间不够，还要固定对象）。
  if (extra && typeof extra.cutoffMs === 'number' && Number.isFinite(extra.cutoffMs)) {
    return CURSOR_PREFIX + Buffer.from(JSON.stringify({ k: key, c: extra.cutoffMs }), 'utf8').toString('base64');
  }
  return CURSOR_PREFIX + Buffer.from(key, 'utf8').toString('base64');
}
function decodeCursor(cur) {
  if (cur === undefined || cur === null || cur === '') return { ok: true, key: null, cutoffMs: null };
  const s = String(cur);
  if (s.indexOf(CURSOR_PREFIX) !== 0) return { ok: false, error: '无效的 cursor（应原样使用上次返回的 nextCursor）' };
  let raw = '';
  try { raw = Buffer.from(s.slice(CURSOR_PREFIX.length), 'base64').toString('utf8'); } catch (e) { raw = ''; }
  let key = raw;
  let cutoffMs = null;
  if (raw && raw.charAt(0) === '{') {
    try {
      const obj = JSON.parse(raw);
      key = typeof obj.k === 'string' ? obj.k : '';
      cutoffMs = (typeof obj.c === 'number' && Number.isFinite(obj.c)) ? obj.c : null;
    } catch (e) { key = ''; }
  }
  key = low(key).replace(/\//g, '\\').replace(/[\\/]+$/, '');
  if (!key) return { ok: false, error: '无效的 cursor（应原样使用上次返回的 nextCursor）' };
  return { ok: true, key: key, cutoffMs: cutoffMs };
}
function parseLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, limit: MAX_CLEAN_PATHS };
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.floor(n) !== n || n <= 0) return { ok: false, error: '无效的 limit（需为正整数，最大 ' + MAX_CLEAN_PATHS + '）' };
  return { ok: true, limit: Math.min(n, MAX_CLEAN_PATHS) };
}
function sortEntries(entries) {
  entries.sort(function (a, b) { return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0); });
  return entries;
}

// 计划指纹：绑定报告类型、年龄阈值、每个候选对象身份与回收站快照。
// 执行/确认时重新计算；不同 → 对象或范围已变化，必须重新预览（B 整改）。
function planFingerprint(v) {
  const entries = (v.entries || []).map(function (e) {
    return {
      key: keyOfPath(e.path),
      bytes: e.bytes || 0,
      identity: e.identity ? safety.identityKey(e.identity) : 'none',
      keep: e.keepKey || null,
    };
  });
  const snap = v.snapshot ? { count: v.snapshot.count, bytes: v.snapshot.bytes, keysHash: v.snapshot.keysHash } : null;
  const payload = {
    type: v.type,
    cutoffMs: (typeof v.cutoffMs === 'number') ? v.cutoffMs : null,
    olderThan: v.olderThan || null,
    irreversible: !!v.irreversible,
    snapshot: snap,
    entries: entries,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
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
  const nextCursor = hasMore && pageEntries.length ? encodeCursor(pageEntries[pageEntries.length - 1].path, { cutoffMs: full.cutoffMs }) : null;
  const remaining = entries.length - (start + pageEntries.length);
  let estBytes;
  if (full.legacyEst !== null && full.legacyEst !== undefined) estBytes = full.legacyEst;
  else estBytes = pageEntries.reduce(function (a, e) { return a + (e.bytes || 0); }, 0);
  const planId = planFingerprint({
    type: full.type, cutoffMs: full.cutoffMs, olderThan: full.olderThan,
    irreversible: full.irreversible, snapshot: full.snapshot, entries: entries,
  });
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
    planId: planId,
    snapshot: full.snapshot || null,
    legacy: !!full.legacy,
    hasExcludes: !!full.hasExcludes,
    entries: entries,
  });
}

function pagePlan(plan, opts) {
  if (!plan || !plan.ok || !Array.isArray(plan.entries)) return { ok: false, error: '无效的清理计划' };
  const o = opts || {};
  const cur = decodeCursor(o.cursor);
  if (!cur.ok) return cur;
  const lim = parseLimit(o.limit);
  if (!lim.ok) return lim;
  const full = Object.assign({}, plan, {
    type: plan.type, cutoffMs: plan.cutoffMs, olderThan: plan.olderThan,
    irreversible: plan.irreversible, snapshot: plan.snapshot,
  });
  // legacyEst 在页面冻结后丢失；按 entries 重新汇总（pagePlan 的调用方都是新报告 pathItems 或已展开项）
  full.legacyEst = (plan.legacyEst !== undefined) ? plan.legacyEst : null;
  return finalizePlan(full, cur.key, lim.limit);
}

function planDryRunNote(v) {
  if (v.type === 'recycle-bin') return '（dry-run 预览）' + (v.note || '清空回收站');
  return '（dry-run 预览）' + (v.olderThan ? '仅 ' + v.olderThan + ' 前：' : '') + '将清理 ' + v.paths.length + ' 个路径' +
    (v.estBytes > 0 ? '，预估逻辑大小约 ' + fmtBytes(v.estBytes) : '') + '（移入回收站，可恢复）' +
    (v.truncated ? '（候选超过 ' + MAX_CLEAN_PATHS + ' 项上限，已截断' +
      (v.remaining > 0 ? '，剩余 ' + v.remaining + ' 项可用 --continue/cursor 继续' : '') + '）' : '');
}

// ---------- 校验 / 计划 ----------
function buildPlan(type, paths, report, opts) {
  const o = opts || {};
  const err = function (msg, extra) { return Object.assign({ ok: false, error: msg }, extra || {}); };
  if (['junk-temp', 'empty-dirs', 'duplicates', 'stale-large', 'old-files', 'recycle-bin'].indexOf(type) < 0) {
    return err('未知清理类型：' + type);
  }
  const ageOpt = parseOlderThanOpt(o);
  if (ageOpt.present && ageOpt.error) return err(ageOpt.error);
  if (ageOpt.present && AGE_TYPES.indexOf(type) < 0) {
    return err('清理类型 ' + type + ' 不支持 --older-than（支持：' + AGE_TYPES.join(' / ') + '）');
  }
  const cur = decodeCursor(o.cursor);
  if (!cur.ok) return cur;
  const lim = parseLimit(o.limit);
  if (!lim.ok) return lim;
  let cutoffMs = null;
  if (ageOpt.present) {
    if (typeof o.cutoffMs === 'number' && Number.isFinite(o.cutoffMs)) cutoffMs = o.cutoffMs;
    else if (cur.cutoffMs !== null) cutoffMs = cur.cutoffMs; // 游标内嵌的截止时刻优先于 now
    else {
      const now = (typeof o.now === 'number' && Number.isFinite(o.now)) ? o.now : Date.now();
      cutoffMs = now - ageOpt.ms;
    }
  }
  const base = { type: type, cutoffMs: cutoffMs, olderThan: ageOpt.present ? ageOpt.text : undefined };

  // 清空回收站不依赖扫描报告；但必须把真实规模与快照交给调用方（不可逆操作绑定范围）。
  if (type === 'recycle-bin') {
    const snap = snapshotRecycle(o);
    if (!snap.ok) {
      return err('无法枚举回收站规模，拒绝规划/执行不可逆操作：' + (snap.error || '未知错误'));
    }
    const note = snap.count === 0
      ? '回收站当前为空，无需清空；此操作不可恢复。'
      : '将从回收站永久删除全部 ' + snap.count + ' 项' + (snap.bytes ? '（约 ' + fmtBytes(snap.bytes) + '）' : '') +
        '，其中包含非本工具删除的文件。此操作不可恢复。';
    const full = Object.assign(base, {
      entries: [], legacyEst: snap.bytes || 0, itemCount: snap.count, irreversible: true, note: note,
      snapshot: { count: snap.count, bytes: snap.bytes, keysHash: snap.keysHash, items: snap.items },
    });
    return finalizePlan(full, null, lim.limit);
  }

  if (!report) return err('未找到扫描报告（请先运行 scan）');
  const meta = reportMeta(report);
  if (meta.roots.length === 0) return err('报告缺少有效扫描根（summary.roots 为空），拒绝执行清理'); // 异常空根
  const ctx = safety.makeContext({ roots: meta.roots, excludes: meta.excludes });
  const sugg = (report.suggestions || []);

  if (!Array.isArray(paths) || paths.length === 0) return err('缺少清理路径');
  if (paths.length > MAX_CLEAN_INPUT) return err('单次清理路径过多（>' + MAX_CLEAN_INPUT + '）');

  // 统一闸门（路径本身）：受保护 / 云同步 / 扫描根归属 / 排除保留范围 / 只读保留对象
  for (const p of paths) {
    const c = safety.checkPath(p, ctx);
    if (c.denied) return err(c.reason);
  }

  // 目录候选的统一处理：旧报告缺保留信息 → 拒绝整目录；新报告 → 必须整子树可证明安全。
  function checkDirCandidate(p, explicitDir) {
    let st = null;
    try { st = fs.lstatSync(p); } catch (e) { /* 可能不存在 */ }
    if (st && st.isSymbolicLink()) return err('拒绝操作符号链接/联接点：' + p);
    const isDir = !!(st && st.isDirectory());
    if ((explicitDir || isDir) && meta.legacy) {
      return err('旧报告缺少保留范围信息（summary.excludes），拒绝整目录处理：' + p + '；请重新扫描后再预览');
    }
    if (isDir) {
      const info = safety.inspectDirectory(p, ctx);
      if (!info.safe) return err('无法证明整目录安全，拒绝整目录操作：' + p + '（' + info.reason + '）');
    }
    return { ok: true, st: st, isDir: isDir };
  }
  function verifyFileIdentity(p, opts2) {
    let id = safety.pathIdentity(p, opts2 || {});
    return id;
  }

  if (type === 'duplicates') {
    const dupGroups = sugg.filter(function (s) { return s.type === 'duplicates' }).reduce(function (a, s) { return a.concat(s.groups || []) }, []);
    const removableSet = {};
    const approxSet = {};
    for (const g of dupGroups) {
      for (const p of (g.removable || [])) {
        if (g.approx === true) approxSet[low(p)] = 1;
        else removableSet[low(p)] = { size: g.size || 0, keep: g.keep || '', group: g };
      }
    }
    const seen = new Set();
    const entries = [];
    for (const p of paths) {
      if (approxSet[low(p)]) return err('路径来自近似重复组（仅头尾抽样相同，未做全量校验），拒绝清理：' + p);
      const info = removableSet[low(p)];
      if (!info) return err('路径不在重复文件建议清单中：' + p);
      const keep = info.keep;
      if (!keep) return err('重复组缺少保留件路径，无法核对内容：' + p);
      const keepCheck = safety.checkPath(keep, ctx, true);
      if (keepCheck.denied) return err('保留件位于被否决范围，拒绝清理：' + keepCheck.reason);
      // B 整改：重新比对当前副本与保留件（大小 + 全量内容摘要），不接受仅凭报告成员关系。
      const idP = verifyFileIdentity(p, { digest: true });
      const idK = verifyFileIdentity(keep, { digest: true });
      if (idP.ok && !idK.ok) return err('无法核对保留件是否存在/可读，拒绝清理重复副本：' + p);
      if (idP.ok && idK.ok) {
        if (idP.size !== idK.size || idP.digest !== idK.digest) {
          return err('重复文件内容已变化（当前副本与保留件不再相同），需要重新扫描并预览：' + p, { code: 'PLAN_STALE', changedPaths: [p] });
        }
        if (info.size && idP.size !== info.size) {
          return err('重复文件大小已变化（报告 ' + info.size + ' B，当前 ' + idP.size + ' B），需要重新扫描并预览：' + p, { code: 'PLAN_STALE', changedPaths: [p] });
        }
      }
      // 两边都不存在（合成/旧测试夹具）允许预览，执行时 0 成功会报错；单边存在由上面覆盖。
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({
        path: p, key: k, bytes: info.size || (idP.ok ? idP.size : 0),
        identity: idP.ok ? idP : { ok: false, missing: true, kind: 'missing' },
        keepKey: guard.canonKey(keep), dupKeep: keep,
      });
    }
    return finalizePlan(Object.assign(base, { entries: sortEntries(entries), legacyEst: null, legacy: meta.legacy, hasExcludes: meta.hasExcludes }), cur.key, lim.limit);
  }

  if (type === 'empty-dirs') {
    const emptySet = {};
    for (const p of (report.emptyDirSample || [])) emptySet[low(p)] = 1;
    for (const p of paths) if (!emptySet[low(p)]) return err('路径不在空文件夹清单中：' + p);
    const seen = new Set();
    const entries = [];
    for (const p of paths) {
      if (meta.legacy) return err('旧报告缺少保留范围信息（summary.excludes），拒绝整目录处理：' + p + '；请重新扫描后再预览');
      const chk = checkDirCandidate(p, true);
      if (!chk.ok) return chk;
      let id;
      if (chk.st) {
        if (!chk.isDir) return err('空文件夹候选已不是目录：' + p, { code: 'PLAN_STALE', changedPaths: [p] });
        id = safety.pathIdentity(p, { emptyDir: true, ctx: ctx });
        if (!id.ok) return err('空文件夹已变化（' + (id.error || id.reason || '不再为空') + '），需要重新扫描并预览：' + p, { code: 'PLAN_STALE', changedPaths: [p] });
      } else {
        id = { ok: false, missing: true, kind: 'missing' };
      }
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({ path: p, key: k, bytes: 0, identity: id });
    }
    return finalizePlan(Object.assign(base, { entries: sortEntries(entries), legacyEst: null, legacy: meta.legacy, hasExcludes: meta.hasExcludes }), cur.key, lim.limit);
  }

  if (type === 'junk-temp') {
    const tempSugg = sugg.find(function (s) { return s.type === 'junk-temp' });
    const whitelist = {};
    for (const p of ((tempSugg && tempSugg.paths) || [])) whitelist[low(p)] = 1;
    if (ageOpt.present) {
      if (meta.legacy) {
        for (const p of paths) {
          let st = null;
          try { st = fs.lstatSync(p); } catch (e) { /* ignore */ }
          if (!st || st.isDirectory()) return err('旧报告缺少保留范围信息（summary.excludes），拒绝整目录年龄展开：' + p + '；请重新扫描后再预览');
        }
      }
      const expanded = [];
      const seen = new Set();
      for (const p of paths) {
        for (const it of expandJunkByAge(p, cutoffMs, { ctx: ctx })) {
          const k = keyOfPath(it.path);
          if (seen.has(k)) continue;
          seen.add(k);
          let id;
          let st = null;
          try { st = fs.lstatSync(it.path); } catch (e) { st = null; }
          if (st && st.isDirectory()) {
            const info = safety.inspectDirectory(it.path, ctx);
            if (!info.safe) return err('无法证明整目录安全，拒绝整目录操作：' + it.path + '（' + info.reason + '）');
            id = { ok: true, kind: 'dir', entries: info.entries, files: info.files, bytes: info.bytes, maxMtimeMs: info.maxMtimeMs };
          } else if (st) {
            id = { ok: true, kind: 'file', size: st.size || 0, mtimeMs: st.mtimeMs || 0 };
          } else {
            id = { ok: false, missing: true, kind: 'missing' };
          }
          expanded.push({ path: it.path, key: k, bytes: it.bytes || 0, identity: id });
        }
      }
      if (expanded.length === 0) return err('没有超过指定年龄（' + ageOpt.text + '）的临时/缓存候选');
      const wlRoots = Object.keys(whitelist).map(function (w) { return low(guard.normalizeLexical(w)); });
      const underWhitelisted = function (p) {
        const lp = low(guard.normalizeLexical(p));
        for (const w of wlRoots) if (lp === w || lp.indexOf(w + '\\') === 0) return true;
        return false;
      };
      for (const it of expanded) {
        const c = safety.checkPath(it.path, ctx);
        if (c.denied) return err(c.reason);
        const lp = low(it.path);
        if (!whitelist[lp] && !underWhitelisted(it.path) && !guard.hasTempSegment(lp)) return err('年龄展开出来的候选不在临时/缓存范围内：' + it.path);
      }
      return finalizePlan(Object.assign(base, { entries: sortEntries(expanded), legacyEst: null, legacy: meta.legacy, hasExcludes: meta.hasExcludes }), cur.key, lim.limit);
    }
    const escaped = [];
    for (const p of paths) {
      const lp = low(p);
      if (whitelist[lp]) continue;
      if (guard.hasTempSegment(lp)) { escaped.push(p); continue; }
      return err('路径不在临时/缓存建议清单中（且非 temp/tmp/cache 等精确临时目录）：' + p);
    }
    let legacyEst = null;
    let usePathItems = false;
    const byPath = new Map();
    if (tempSugg && Array.isArray(tempSugg.pathItems) && tempSugg.pathItems.length) {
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
      const chk = checkDirCandidate(p, false);
      if (!chk.ok) return chk;
      let id; let bytes;
      if (chk.st && chk.isDir) {
        const info = safety.inspectDirectory(p, ctx);
        if (!info.safe) return err('无法证明整目录安全，拒绝整目录操作：' + p + '（' + info.reason + '）');
        id = { ok: true, kind: 'dir', entries: info.entries, files: info.files, bytes: info.bytes, maxMtimeMs: info.maxMtimeMs };
        bytes = usePathItems ? (byPath.has(low(p)) ? byPath.get(low(p)) : info.bytes) : null;
      } else if (chk.st) {
        if (!chk.st.isFile()) return err('候选不是普通文件/目录：' + p);
        id = { ok: true, kind: 'file', size: chk.st.size || 0, mtimeMs: chk.st.mtimeMs || 0 };
        bytes = usePathItems ? (byPath.has(low(p)) ? byPath.get(low(p)) : (chk.st.size || 0)) : null;
      } else {
        id = { ok: false, missing: true, kind: 'missing' };
        bytes = usePathItems ? (byPath.get(low(p)) || 0) : null;
      }
      seen.add(k);
      entries.push({ path: p, key: k, bytes: bytes, identity: id });
    }
    // 父子路径不可重复累计：若同时选了目录与其子路径，子路径被父目录覆盖（只处理父目录）
    const dirKeys = entries.filter(function (e) { return e.identity && e.identity.kind === 'dir'; }).map(function (e) { return e.key; });
    const filtered = entries.filter(function (e) {
      for (const dk of dirKeys) if (dk !== e.key && safety.sameOrUnder(e.key, dk)) return false;
      return true;
    });
    const full = Object.assign(base, { entries: sortEntries(filtered), legacyEst: legacyEst, legacy: meta.legacy, hasExcludes: meta.hasExcludes });
    if (escaped.length > 0) full.escapedWhitelist = escaped;
    if (!tempSugg) full.note = '报告中没有 junk-temp 建议项，本次为显式指定临时目录';
    return finalizePlan(full, cur.key, lim.limit);
  }

  if (type === 'stale-large' || type === 'old-files') {
    const label = type === 'stale-large' ? '陈旧大文件' : '老旧文件';
    const items = sugg.filter(function (s) { return s.type === type }).reduce(function (a, s) { return a.concat(s.items || []) }, []);
    const set = {};
    for (const it of items) set[low(it.path)] = it.bytes || 0;
    const kept = [];
    const seen = new Set();
    for (const p of paths) {
      if (!set[low(p)]) return err('路径不在' + label + '清单中：' + p);
      let st = null;
      try { st = fs.lstatSync(p); } catch (e) { st = null; }
      if (st && st.isSymbolicLink()) return err('拒绝操作符号链接/联接点：' + p);
      if (st && st.isDirectory()) return err(label + '候选不是普通文件：' + p);
      let bytes = set[low(p)] || 0;
      let id;
      if (st && st.isFile()) {
        if (cutoffMs !== null) {
          let ss;
          try { ss = fs.statSync(p); } catch (e) { continue; }
          if (!ageLib.isOldEnough(ss, cutoffMs)) continue;
        }
        id = { ok: true, kind: 'file', size: st.size || 0, mtimeMs: st.mtimeMs || 0 };
        if (st.size) bytes = st.size;
      } else {
        if (cutoffMs !== null) {
          // 无现成 stat 时不能证明年龄 → 跳过
          continue;
        }
        id = { ok: false, missing: true, kind: 'missing' };
      }
      const k = keyOfPath(p);
      if (seen.has(k)) continue;
      seen.add(k);
      kept.push({ path: p, key: k, bytes: bytes, identity: id });
    }
    if (cutoffMs !== null && kept.length === 0) return err('没有超过指定年龄（' + ageOpt.text + '）的' + label + '候选');
    return finalizePlan(Object.assign(base, { entries: sortEntries(kept), legacyEst: null, legacy: meta.legacy, hasExcludes: meta.hasExcludes }), cur.key, lim.limit);
  }

  return err('未知清理类型：' + type);
}
const validate = buildPlan;

// ---------- 体积测量 / 卷可用空间采样 ----------
function measurePathBytes(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return { bytes: 0, complete: false }; } // C 整改：不可读/不存在不当成 0 的完整值
  if (st.isSymbolicLink()) return { bytes: 0, complete: false };
  if (st.isDirectory()) {
    let bytes = 0, visited = 0, complete = true;
    const stack = [p];
    while (stack.length) {
      const cur = stack.pop();
      let ents;
      try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) { complete = false; continue; }
      for (const en of ents) {
        visited++;
        if (visited > 500000) return { bytes: bytes, complete: false };
        if (en.isSymbolicLink()) { complete = false; continue; }
        const fp = path.join(cur, en.name);
        let cst;
        try { cst = fs.lstatSync(fp); } catch (e) { complete = false; continue; }
        if (cst.isDirectory()) stack.push(fp);
        else if (cst.isFile()) bytes += cst.size || 0;
        else complete = false;
      }
    }
    return { bytes: bytes, complete: complete };
  }
  if (st.isFile()) return { bytes: st.size || 0, complete: true };
  return { bytes: 0, complete: false };
}

function driveOf(p) {
  const m = /^([a-zA-Z]):/.exec(String(p || ''));
  return m ? m[1].toUpperCase() + ':' : null;
}
function availOfStatfs(s) {
  if (typeof s === 'number' && Number.isFinite(s)) return s;
  if (!s || typeof s !== 'object') return null;
  if (typeof s.available === 'number' && Number.isFinite(s.available)) return s.available;
  if (typeof s.avail === 'number' && Number.isFinite(s.avail)) return s.avail;
  const bs = Number(s.bsize || s.frsize || 0);
  const b = (s.bavail != null) ? Number(s.bavail) : (s.bfree != null ? Number(s.bfree) : NaN);
  if (!Number.isFinite(bs) || !Number.isFinite(b) || bs <= 0) return null;
  return bs * b;
}
function sampleVolumes(paths, o) {
  const stat = (o && typeof o.statfs === 'function') ? o.statfs : function defaultStatfs(p) {
    if (typeof fs.statfsSync !== 'function') { const e = new Error('statfsSync unavailable'); e.code = 'ENOSYS'; throw e; }
    return fs.statfsSync(p);
  };
  const driveSet = new Set();
  for (const p of (paths || [])) { const d = driveOf(p); if (d) driveSet.add(d); }
  if (driveSet.size === 0) return null;
  const out = {};
  for (const d of driveSet) {
    try {
      const s = stat(d + '\\');
      const avail = availOfStatfs(s);
      if (avail === null) throw new Error('无法解析可用空间');
      out[d] = { ok: true, available: avail };
    } catch (e) {
      out[d] = { ok: false, error: (e && e.message) || String(e) };
    }
  }
  return out;
}
function buildSpace(beforeMap, afterMap) {
  if (!beforeMap || !afterMap) return { status: 'unknown', reason: '无法可靠采样同卷可用空间前后值' };
  const drives = [];
  for (const d of Object.keys(beforeMap)) {
    const b = beforeMap[d], a = afterMap[d];
    if (!b || !a || !b.ok || !a.ok) continue;
    drives.push({
      drive: d,
      availableBefore: b.available,
      availableAfter: a.available,
      deltaBytes: a.available - b.available,
    });
  }
  if (drives.length === 0) return { status: 'unknown', reason: '卷可用空间采样失败（不可靠测量不推算净变化）' };
  const note = '同卷可用空间前后采样差，可能受其他进程并发写入影响，不等于本次操作单独造成的净变化';
  if (drives.length === 1) return Object.assign({ status: 'measured', note: note }, drives[0]);
  return { status: 'measured', drives: drives, note: note };
}

// 清理脚本只内联短常量，路径清单走 UTF-8 JSON 临时文件；每项独立 try/catch 并输出逐项结果，
// 避免一项异常中断后续，也避免「只知总数、不知具体哪项失败」。
function buildRecycleScript(pathsFile) {
  // PowerShell 5.1 注意：`@(... | ConvertFrom-Json)` 会把数组再包一层（Count=1, p0=Object[]），
  // 必须先把 ConvertFrom-Json 结果赋值给变量再 `@($parsed)` 展平（单元素/多元素都安全）。
  return '$ErrorActionPreference="Continue"; Add-Type -AssemblyName Microsoft.VisualBasic; ' +
    '$parsed = [System.IO.File]::ReadAllText(\'' + escPS(pathsFile) + '\', [System.Text.Encoding]::UTF8) | ConvertFrom-Json; ' +
    '$paths = @($parsed); ' +
    '$ok = 0; for ($i = 0; $i -lt $paths.Count; $i++) { $p = $paths[$i]; try { ' +
    'if (Test-Path -LiteralPath $p) { $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop; ' +
    'if ($item -and $item.PSIsContainer) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, "OnlyErrorDialogs", "SendToRecycleBin"); $ok++; Write-Output ("ITEM " + $i + " OK") } ' +
    'elseif ($item) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, "OnlyErrorDialogs", "SendToRecycleBin"); $ok++; Write-Output ("ITEM " + $i + " OK") } ' +
    'else { Write-Output ("ITEM " + $i + " FAIL not-found") } } else { Write-Output ("ITEM " + $i + " FAIL not-found") } ' +
    '} catch { Write-Output ("ITEM " + $i + " FAIL " + $_.Exception.Message) } }; ' +
    'Write-Output ("OK " + $ok)';
}

function parseItemLines(out) {
  const map = new Map();
  const re = /(?:^|\r?\n)ITEM (\d+) (OK|FAIL)(?: ([^\r\n]*))?/g;
  let m;
  while ((m = re.exec(String(out || '')))) {
    const i = Number(m[1]);
    if (Number.isFinite(i)) map.set(i, { ok: m[2] === 'OK', reason: (m[3] || '').trim() || null });
  }
  return map;
}

function safeAudit(o, entry) {
  try {
    const fn = (o && typeof o.appendAudit === 'function') ? o.appendAudit : appendAudit;
    const r = fn(entry);
    if (r === false) return { ok: false, error: '审计写入返回失败' };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

// 当前执行页的条目（plan.entries 保存全量排序候选供续页切片；v.paths 是当前页路径）。
function planPageEntries(v) {
  const all = Array.isArray(v.entries) ? v.entries : [];
  if (!Array.isArray(v.paths)) return all;
  const set = new Set(v.paths.map(keyOfPath));
  return all.filter(function (e) { return set.has(keyOfPath(e.path)); });
}

// ---------- 计划执行前复核（B 整改）----------
function verifyPlanFresh(v, report, o) {
  if (!v || !v.ok) return { ok: false, error: '无效的清理计划' };
  if (v.type === 'recycle-bin') {
    const snap = snapshotRecycle(o);
    if (!snap.ok) return { ok: false, code: 'PLAN_STALE', error: '无法枚举回收站，不可逆操作不能核实范围，拒绝执行：' + (snap.error || '未知错误') };
    const prev = v.snapshot;
    if (!prev || prev.keysHash !== snap.keysHash || prev.count !== snap.count) {
      return {
        ok: false, code: 'PLAN_STALE', changedPaths: ['*'],
        error: '回收站内容在预览后发生变化（预览 ' + (prev ? prev.count : '?') + ' 项，当前 ' + snap.count + ' 项），请重新预览确认后再执行',
      };
    }
    return { ok: true, snapshot: snap };
  }
  const meta = reportMeta(report);
  if (!report || meta.roots.length === 0) return { ok: false, error: '报告缺少有效扫描根（summary.roots 为空），拒绝执行清理' };
  const ctx = safety.makeContext({ roots: meta.roots, excludes: meta.excludes });
  if (!Array.isArray(v.entries)) return { ok: false, error: '清理计划缺少候选明细' };
  const changed = [];
  const entriesToCheck = planPageEntries(v);
  for (const e of entriesToCheck) {
    if (!e || !e.path) return { ok: false, error: '清理计划包含无效条目' };
    if (!e.identity || typeof e.identity !== 'object') return { ok: false, error: '清理计划缺少对象身份信息，请重新预览：' + e.path };
    const chk = safety.checkPath(e.path, ctx);
    if (chk.denied) return { ok: false, error: chk.reason };
    let curId;
    if (v.type === 'duplicates') {
      curId = safety.pathIdentity(e.path, { digest: true });
      if (curId.ok) {
        if (!e.dupKeep) return { ok: false, error: '重复组缺少保留件路径：' + e.path };
        const keepChk = safety.checkPath(e.dupKeep, ctx, true);
        if (keepChk.denied) return { ok: false, error: keepChk.reason };
        const keepId = safety.pathIdentity(e.dupKeep, { digest: true });
        if (!keepId.ok) return { ok: false, code: 'PLAN_STALE', changedPaths: [e.path], error: '保留件在预览后消失或不可读，需要重新预览：' + e.dupKeep };
        if (curId.size !== keepId.size || curId.digest !== keepId.digest) {
          changed.push(e.path);
          continue;
        }
      }
    } else if (e.identity.kind === 'dir' && e.identity.empty) {
      curId = safety.pathIdentity(e.path, { emptyDir: true, ctx: ctx });
    } else if (e.identity.kind === 'dir') {
      const info = safety.inspectDirectory(e.path, ctx);
      if (!info.complete) return { ok: false, code: 'PLAN_STALE', changedPaths: [e.path], error: '目录在预览后不可完整检查，拒绝执行：' + e.path + '（' + info.reason + '）' };
      curId = { ok: true, kind: 'dir', entries: info.entries, files: info.files, bytes: info.bytes, maxMtimeMs: info.maxMtimeMs };
    } else {
      curId = safety.pathIdentity(e.path, {});
    }
    if (curId.ok !== true) {
      // 预览时已不存在的夹具对象：执行时保持不存在（不会删除任何东西）；若出现则视为变化
      const wasMissing = e.identity && e.identity.ok === false && e.identity.missing === true;
      if (wasMissing && curId.missing === true) continue;
      changed.push(e.path);
      continue;
    }
    const prevKey = safety.identityKey(e.identity);
    const curKey = safety.identityKey(curId);
    if (prevKey !== curKey) changed.push(e.path);
  }
  if (changed.length > 0) {
    return {
      ok: false, code: 'PLAN_STALE', changedPaths: changed,
      error: '对象在预览后发生变化，需要重新预览后再执行（' + changed.length + ' 项）：' + changed.slice(0, 5).join('；') +
        (changed.length > 5 ? ' 等' : ''),
    };
  }
  return { ok: true };
}

// ---------- 执行 ----------
async function execute(type, paths, report, dryRun, opts) {
  const o = opts || {};
  // v0.19：execute 复用已算好的计划（opts.plan）或按同一 opts（含 cutoffMs）重建。
  const hadPlan = !!(o.plan && o.plan.ok);
  const v = hadPlan ? o.plan : buildPlan(type, paths, report, o);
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
    planId: v.planId || null,
  };
  if (dryRun) {
    return Object.assign({
      ok: true, dryRun: true, type: type, paths: v.paths, estBytes: v.estBytes,
      itemCount: v.itemCount, olderThan: v.olderThan, irreversible: !!v.irreversible,
      note: planDryRunNote(v),
      space: { status: 'unknown', reason: '未执行，无卷可用空间变化可测' },
      logicalRemovedBytes: undefined, recycledConfirmedBytes: undefined,
      safetySkipped: v.safetySkipped, pathsIncomplete: v.pathsIncomplete, pathsTruncated: v.pathsTruncated,
    }, pageMeta);
  }

  try {
    // 不可逆操作与普通清理都在写前重新核实：范围/对象变化一律零写入
    const fresh = verifyPlanFresh(v, report, o);
    if (!fresh.ok) return fresh;

    if (type === 'recycle-bin') {
      const before = fresh.snapshot;
      const beforeVol = sampleVolumes(before.items.map(function (x) { return x.originalPath; }).filter(Boolean), o);
      if (before.count === 0) {
        const audit = safeAudit(o, {
          ts: new Date().toISOString(), type: type, action: 'empty-recycle-bin',
          paths: ['*:\\$RECYCLE.BIN'], requested: 0, executed: 0, total: 0, removed: 0,
          scanEstimateBytes: 0, logicalRemovedBytes: 0, recycledConfirmedBytes: 0,
          space: { status: 'unknown', reason: '回收站为空，未执行' },
          result: 'noop', detail: '回收站当前为空，未执行清空',
        });
        return {
          ok: true, noop: true, changed: false, executed: 0, total: 0, itemCount: 0,
          logicalRemovedBytes: 0, recycledConfirmedBytes: 0, freedBytes: 0, removed: 0,
          space: { status: 'unknown', reason: '回收站为空，未执行' },
          items: [], failedPaths: [], retryPaths: [], planId: v.planId,
          note: '回收站当前为空，无需清空',
          auditFailed: audit.ok ? undefined : true,
        };
      }
      const result = runner('$ErrorActionPreference="Stop"; try { Clear-RecycleBin -Force -ErrorAction Stop; Write-Output "OK" } catch { Write-Output ("ERR " + $_.Exception.Message); exit 1 }');
      const after = snapshotRecycle(o);
      const stdoutOk = /(^|\r?\n)OK\s*(\r?\n|$)/.test(String(result.out || ''));
      const procOk = !!(result.ok && stdoutOk);
      const errText = String(result.err || '').trim().slice(0, 300);
      const afterVol = after.ok ? sampleVolumes(before.items.map(function (x) { return x.originalPath; }).filter(Boolean), o) : null;
      const space = buildSpace(beforeVol, afterVol);

      // 枚举失败 → 结果未知，不得把未知当成成功或 0
      if (!after.ok) {
        const audit = safeAudit(o, {
          ts: new Date().toISOString(), type: type, action: 'empty-recycle-bin',
          paths: ['*:\\$RECYCLE.BIN'], requested: before.count, executed: null, total: before.count, removed: null,
          scanEstimateBytes: before.bytes, logicalRemovedBytes: null, recycledConfirmedBytes: null,
          space: space, items: before.items.map(function (x) { return { key: x.key, originalPath: x.originalPath, bytes: x.size, status: 'unknown', recoveryKey: null }; }),
          result: 'unknown', detail: '清空后无法枚举回收站：' + (after.error || '未知错误'),
        });
        return {
          ok: false, outcome: 'unknown', partial: true, executed: null, total: before.count,
          itemCount: before.count, error: '清空后无法枚举回收站，结果未知（不能确认已清空）；请手动检查回收站后重新预览：' + (after.error || '未知错误'),
          before: before.count, after: null, stderr: errText, stdout: String(result.out || '').slice(0, 200),
          space: space, auditFailed: audit.ok ? undefined : true, planId: v.planId,
        };
      }
      const afterKeySet = new Set(after.items.map(function (x) { return x.key; }));
      const items = before.items.map(function (x) {
        const removed = !afterKeySet.has(x.key);
        return { key: x.key, originalPath: x.originalPath, bytes: x.size, status: removed ? 'removed' : 'remaining', recoveryKey: null };
      });
      const removedItems = items.filter(function (x) { return x.status === 'removed'; });
      const remainingItems = items.filter(function (x) { return x.status !== 'removed'; });
      const removedCount = removedItems.length;
      const removedBytes = removedItems.reduce(function (a, x) { return a + (x.bytes || 0); }, 0);
      const failedPaths = remainingItems.map(function (x) { return x.originalPath || x.key; });
      let complete = removedCount === before.count && after.count === 0;
      let partial = !complete && (removedCount > 0 || (after.count < before.count));
      if (!complete && removedCount === 0 && after.count < before.count) {
        // 键集合无法对应但数量下降：按下降数计，剩余仍待核
        partial = true;
      }
      const audit = safeAudit(o, {
        ts: new Date().toISOString(), type: type, action: 'empty-recycle-bin',
        paths: ['*:\\$RECYCLE.BIN'], requested: before.count, executed: removedCount, total: before.count, removed: removedCount,
        scanEstimateBytes: before.bytes, logicalRemovedBytes: removedBytes, recycledConfirmedBytes: removedBytes,
        space: space, items: items,
        frozenProbe: space,
        result: complete ? 'ok' : (partial ? 'partial' : 'error'),
        detail: complete ? '' : ('请求 ' + before.count + '，确认移走 ' + removedCount + '，待核 ' + remainingItems.length +
          (procOk ? '' : '；PowerShell 未确认完成') + (errText ? '：' + errText : '')),
      });
      const spaceNote = space.status === 'measured'
        ? '；卷可用空间变化 ' + (space.deltaBytes >= 0 ? '+' : '') + fmtBytes(space.deltaBytes)
        : '；卷可用空间变化 未知';
      if (!complete) {
        if (removedCount === 0) {
          return {
            ok: false, executed: 0, total: before.count, itemCount: before.count, removed: 0,
            logicalRemovedBytes: 0, recycledConfirmedBytes: 0, freedBytes: 0,
            failedPaths: failedPaths, items: items, space: space,
            error: '清空回收站未完成（0/' + before.count + '）：' + (errText || 'PowerShell 未确认完成，回收站条目数未下降'),
            before: before.count, after: after.count, stderr: errText, stdout: String(result.out || '').slice(0, 200),
            auditFailed: audit.ok ? undefined : true, planId: v.planId,
          };
        }
        return {
          ok: false, partial: true, outcome: 'partial', executed: removedCount, total: before.count,
          itemCount: before.count, removed: removedCount,
          logicalRemovedBytes: removedBytes, recycledConfirmedBytes: removedBytes, freedBytes: removedBytes,
          failedPaths: failedPaths, items: items, space: space,
          error: '回收站未完全清空：请求 ' + before.count + ' 项，确认移走 ' + removedCount + ' 项，仍有 ' + remainingItems.length + ' 项待核' +
            (procOk ? '' : '（PowerShell 未确认完成）') + spaceNote,
          note: '请求 ' + before.count + '，确认移走 ' + removedCount + '，待核 ' + remainingItems.length + spaceNote,
          before: before.count, after: after.count, stderr: errText, stdout: String(result.out || '').slice(0, 200),
          auditFailed: audit.ok ? undefined : true, auditError: audit.ok ? undefined : audit.error, planId: v.planId,
        };
      }
      const out = {
        ok: true, executed: removedCount, total: before.count, itemCount: before.count, removed: removedCount,
        logicalRemovedBytes: removedBytes, recycledConfirmedBytes: removedBytes, freedBytes: removedBytes,
        failedPaths: [], items: items, space: space, before: before.count, after: after.count,
        note: '回收站已清空（删除 ' + removedCount + ' 项，永久不可恢复）' + spaceNote,
        auditFailed: audit.ok ? undefined : true, auditError: audit.ok ? undefined : audit.error, planId: v.planId,
      };
      if (!audit.ok) {
        return Object.assign(out, { ok: false, error: '回收站已清空（' + removedCount + ' 项），但审计写入失败，结果记录不完整：' + (audit.error || '未知错误') });
      }
      return out;
    }

    // ---------- 普通清理（移入回收站） ----------
    const pageEntries = planPageEntries(v);
    const sizeBefore = Object.create(null);
    let sizeIncomplete = false;
    for (const e of pageEntries) {
      try {
        const m = measurePathBytes(e.path);
        sizeBefore[e.path] = m.bytes;
        if (!m.complete) sizeIncomplete = true;
      } catch (err2) { sizeBefore[e.path] = 0; sizeIncomplete = true; }
    }
    const beforeVol = sampleVolumes(pageEntries.map(function (e) { return e.path; }), o);
    const pathsTmp = path.join(os.tmpdir(), 'dsk-clean-paths-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.json');
    let result;
    try {
      fs.writeFileSync(pathsTmp, JSON.stringify(pageEntries.map(function (e) { return e.path; })), 'utf8');
      result = runner(buildRecycleScript(pathsTmp));
    } finally {
      try { fs.unlinkSync(pathsTmp); } catch (e) { /* ignore */ }
    }
    const outText = String(result.out || '');
    const itemLines = parseItemLines(outText);
    // 逐项状态：优先用脚本逐项输出；无逐项行（注入替身/旧脚本）时按执行后原路径是否仍存在推定
    const items = [];
    for (let i = 0; i < pageEntries.length; i++) {
      const e = pageEntries[i];
      const line = itemLines.get(i);
      let status, reason = null;
      if (line) {
        status = line.ok ? 'moved' : 'failed';
        reason = line.reason;
      } else {
        const exists = fs.existsSync(e.path);
        if (!exists) status = 'moved';
        else { status = 'failed'; reason = result.ok ? null : (String(result.err || '').trim().slice(0, 200) || '执行器未确认'); }
      }
      items.push({ path: e.path, bytes: sizeBefore[e.path] || 0, status: status, reason: reason, recoveryKey: null });
    }
    // R2（v0.25.0）：删除“无逐项行且 OK N>0 时把前 N 项强标 moved”的替身兼容分支。
    // 没有逐项行时只能按原路径是否仍存在判定；不能证明已移走的项保持 failed（诚实结果），
    // 由随后的 recoveryUnverified / 恢复键逻辑兜底，不得凭执行器总数声称成功。
    const executed = items.filter(function (x) { return x.status === 'moved'; }).length;
    // 可恢复键映射（真实执行或显式注入 lister 时；注入 runPS 的测试默认不读真实回收站）
    // 真机发现：在非交互 Session 0 中 Shell 删除会退化为永久删除，回收站里没有对应 $I 条目；
    // 若 moved 项拿不到 recoveryKey，必须标记 recoveryUnverified，不能继续声称“已移入回收站”。
    let recoveryUnverified = false;
    if (typeof o.listRecycle === 'function' || typeof o.runPS !== 'function') {
      let listed = null;
      try {
        listed = typeof o.listRecycle === 'function' ? o.listRecycle() : require('./recyclebin.js').list();
      } catch (e) { listed = null; }
      if (Array.isArray(listed)) {
        const idx = new Map();
        for (const it of listed) {
          if (it && it.originalPath) idx.set(guard.canonKey(it.originalPath), it.key || null);
          if (it && it.originalPath && it.key) idx.set(guard.canonKey(it.originalPath), it.key);
        }
        for (const it of items) if (it.status === 'moved') it.recoveryKey = idx.get(guard.canonKey(it.path)) || null;
      }
      const movedCount = items.filter(function (x) { return x.status === 'moved'; }).length;
      const keyedCount = items.filter(function (x) { return x.status === 'moved' && x.recoveryKey; }).length;
      if (movedCount > 0 && keyedCount < movedCount) recoveryUnverified = true;
    }
    // D 整改：把已确认移入回收站且拿到恢复 key 的项写入独立恢复索引（审计轮转后仍可匹配）。
    let recoveryIndexWarning = null;
    try {
      const rec = items.filter(function (x) { return x.status === 'moved' && x.recoveryKey; })
        .map(function (x) { return { key: x.recoveryKey, originalPath: x.path, size: x.bytes || 0 }; });
      if (rec.length) {
        const ri = require('./recycle-index.js').recordMoved(rec);
        if (!ri || ri.ok === false) recoveryIndexWarning = (ri && ri.error) || '恢复索引写入失败';
      }
    } catch (e) { recoveryIndexWarning = (e && e.message) || String(e); }
    const movedItems = items.filter(function (x) { return x.status === 'moved'; });
    const failedItems = items.filter(function (x) { return x.status !== 'moved'; });
    const failedPaths = failedItems.map(function (x) { return x.path; });
    let freedActual = 0;
    for (const it of items) {
      if (it.status === 'moved' && !fs.existsSync(it.path)) freedActual += it.bytes || 0;
    }
    // R2（v0.25.0）：recoveryUnverified 时“确认移入回收站量”只计拿到 recoveryKey 的 moved 项
    //（没有恢复键的项无法确认进了回收站，不得计入 recycledConfirmedBytes）；已验证路径保持原口径。
    const recycledConfirmed = movedItems.reduce(function (a, x) {
      if (recoveryUnverified && !x.recoveryKey) return a;
      return a + (x.bytes || 0);
    }, 0);
    const recycledUnverifiedBytes = recoveryUnverified
      ? movedItems.reduce(function (a, x) { return a + (x.recoveryKey ? 0 : (x.bytes || 0)); }, 0)
      : 0;
    const afterVol = sampleVolumes(pageEntries.map(function (e) { return e.path; }), o);
    const space = buildSpace(beforeVol, afterVol);
    const errText = String(result.err || '').trim().slice(0, 300);
    const succeeded = executed > 0;
    const partial = succeeded && executed < pageEntries.length;
    const total = pageEntries.length;
    const spaceNote = space.status === 'measured'
      ? '；卷可用空间变化 ' + (space.deltaBytes >= 0 ? '+' : '') + fmtBytes(space.deltaBytes)
      : '；卷可用空间变化 未知';
    const auditEntry = {
      ts: new Date().toISOString(), type: type, action: 'move-to-recycle-bin',
      paths: pageEntries.map(function (e) { return e.path; }),
      requested: total, executed: executed, total: total,
      scanEstimateBytes: (typeof v.estBytes === 'number') ? v.estBytes : undefined,
      freedBytes: freedActual,
      logicalRemovedBytes: freedActual,
      recycledConfirmedBytes: recycledConfirmed,
      recycledUnverifiedBytes: recycledUnverifiedBytes || undefined,
      freedBytesPartial: sizeIncomplete || undefined,
      space: space,
      items: items,
      result: succeeded ? (partial ? 'partial' : 'ok') : 'error',
      recoveryUnverified: recoveryUnverified || undefined,
      olderThan: v.olderThan || undefined,
      cutoffMs: (typeof v.cutoffMs === 'number') ? v.cutoffMs : undefined,
      cursor: v.cursor || undefined,
      // R7（v0.30.0）：临时段逃生通道（escapedWhitelist）必须写进审计，事后可核对哪些路径绕过了白名单。
      escapedWhitelist: (Array.isArray(v.escapedWhitelist) && v.escapedWhitelist.length) ? v.escapedWhitelist : undefined,
      planId: v.planId,
      detail: succeeded
        ? (partial ? ('仅 ' + executed + '/' + total + ' 成功；待核：' + failedPaths.slice(0, 5).join('；')) : '')
        : (errText || ('executed=0 of ' + total)),
    };
    const audit = safeAudit(o, auditEntry);
    const baseOut = {
      ok: succeeded, partial: partial,
      executed: executed, total: total, requested: total,
      items: items, failedPaths: failedPaths, retryPaths: failedPaths,
      // C 整改：四类量分开——预估 / 原路径消失的逻辑大小 / 确认移入回收站 / 同卷可用空间净变化
      estBytes: v.estBytes,
      logicalRemovedBytes: freedActual,
      recycledConfirmedBytes: recycledConfirmed,
      recycledUnverifiedBytes: recycledUnverifiedBytes || undefined,
      freedBytes: freedActual,
      freedBytesPartial: sizeIncomplete || undefined,
      space: space,
      volumeDeltaBytes: space.status === 'measured' && typeof space.deltaBytes === 'number' ? space.deltaBytes : null,
      escapedWhitelist: v.escapedWhitelist,
      auditFailed: audit.ok ? undefined : true,
      auditError: audit.ok ? undefined : audit.error,
      recoveryIndexWarning: recoveryIndexWarning || undefined,
      recoveryUnverified: recoveryUnverified || undefined,
      planId: v.planId,
    };
    if (!succeeded) {
      return Object.assign(baseOut, {
        ok: false,
        error: '没有文件被移入回收站（0/' + total + '）：' + (errText || '目标可能已不存在、被占用或权限不足'),
        stderr: errText,
      }, pageMeta);
    }
    const unverifiedNote = '无法确认已移入回收站（可能已永久删除；recoveryKey 缺失）';
    const note = partial
      ? ('请求 ' + total + '，确认移走 ' + executed + '，待核 ' + (total - executed) +
        '；原路径逻辑大小减少约 ' + fmtBytes(freedActual) + spaceNote +
        '（待核项：' + failedPaths.slice(0, 3).join('；') + (failedPaths.length > 3 ? ' 等' : '') + '）' +
        (recoveryUnverified ? '；' + unverifiedNote : ''))
      : (recoveryUnverified
        ? ('已执行 ' + executed + '/' + total + ' 项，但' + unverifiedNote + '；原路径逻辑大小减少约 ' + fmtBytes(freedActual) + spaceNote)
        : ('已移入回收站 ' + executed + '/' + total + ' 项；原路径逻辑大小减少约 ' + fmtBytes(freedActual) + spaceNote));
    const out = Object.assign({ ok: true, note: note }, baseOut, pageMeta);
    if (!audit.ok) {
      return Object.assign(out, {
        ok: false,
        error: '清理已执行（' + executed + '/' + total + '），但审计写入失败，可恢复映射可能缺失：' + (audit.error || '未知错误'),
      });
    }
    return out;
  } catch (e) {
    return { ok: false, error: '执行失败：' + (e && e.message ? e.message : String(e)) };
  }
}

function runPS(script) {
  try {
    // PowerShell 5.1 的 stdout 默认用控制台代码页（中文系统 GBK），而 Node 按 UTF-8 解码；
    // 统一在脚本开头切换输出编码，避免 $_.Exception.Message 等本地化错误在审计里变乱码。
    const full = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ' + String(script || '');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', utf16leB64(full)], {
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
  MAX_CLEAN_PATHS, MAX_CLEAN_INPUT, MAX_CLEAN_BATCHES, AGE_TYPES, parseOlderThanOpt, subtreeOldEnough,
  expandJunkByAge, measurePathBytes, snapshotRecycle, planFingerprint,
};
