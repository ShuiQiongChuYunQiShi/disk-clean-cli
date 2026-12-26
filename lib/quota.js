// lib/quota.js — 每用户 / 每目录配额分析（复用 MFT 直读目录聚合）
// 企业场景："谁的磁盘占用最大" 一目了然。基于 $MFT 目录占用表，按 C:\Users\* 前缀分组。
'use strict';
const mftLib = require('./mftscan.js');

const USER_SUBDIRS = ['Downloads', 'Documents', 'Desktop', 'Pictures', 'Videos', 'Music', 'AppData'];
const USER_SUBDIRS_LOW = USER_SUBDIRS.map(function(s) { return s.toLowerCase(); });

function norm(p) { return String(p).replace(/\\+$/, '').toLowerCase(); }

const SYSTEM_USERS = ['public', 'default', 'default user', 'all users'];

// 纯聚合函数（便于单测）：dirsFull 的每个条目已是“该目录子树合计”，
// 只能取顶层用户目录（Users\<name>）与直接子目录（Users\<name>\<sub>）做精确查表。
// 旧实现遍历所有目录并把每个 d.bytes 累加——父子目录重复计费（每个文件最多被算 8 次），
// 且 `p.indexOf('c:\\users')` 会把 C:\UsersOther 也算成用户目录。
function aggregate(dirsFull, drive, totalBytes) {
  const prefix = norm(drive + '\\'); // e.g. 'c:'
  const prefixSep = prefix + '\\';
  const byPath = new Map();
  const display = new Map();
  for (const d of (dirsFull || [])) {
    const raw = String(d && d.path || '');
    const n = norm(raw);
    if (!n.startsWith(prefixSep)) continue;
    const rel = n.slice(prefixSep.length);
    if (!rel) continue;
    byPath.set(rel, d);
    const segs = raw.split(/[\\/]+/).filter(Boolean);
    display.set(rel, segs[segs.length - 1] || rel);
  }
  const users = new Map();
  for (const [rel, d] of byPath) {
    const m = /^users\\([^\\]+)$/.exec(rel);
    if (!m) continue;
    const uname = m[1];
    if (SYSTEM_USERS.indexOf(uname) >= 0) continue;
    const subs = {};
    for (let i = 0; i < USER_SUBDIRS_LOW.length; i++) {
      const sd = byPath.get('users\\' + uname + '\\' + USER_SUBDIRS_LOW[i]);
      if (sd) subs[USER_SUBDIRS[i]] = sd.bytes || 0;
    }
    users.set(uname, {
      name: display.get('users\\' + uname) || uname,
      bytes: d.bytes || 0,
      files: d.files || 0,
      subs: subs,
    });
  }
  const userList = Array.from(users.values()).map(function(u) {
    return {
      name: u.name, bytes: u.bytes, files: u.files,
      subdirs: USER_SUBDIRS.filter(function(s) { return Object.prototype.hasOwnProperty.call(u.subs, s); })
        .map(function(s) { return { name: s, bytes: u.subs[s] }; })
    };
  }).sort(function(a, b) { return b.bytes - a.bytes; });
  const usersTotal = userList.reduce(function (a, u) { return a + u.bytes; }, 0);
  const total = typeof totalBytes === 'number' && totalBytes >= 0 ? totalBytes : usersTotal;
  return { users: userList, systemBytes: Math.max(0, total - usersTotal) };
}

// drive: 'C:'；返回 { ok, drive, users: [{name, bytes, files, subdirs: [{name, bytes}]}], systemBytes, elapsedMs }
// opts 透传给 mftscan.scan（如 shouldCancel / refresh / cache；不改变无 opts 时的行为）。
function analyze(drive, opts) {
  const r = mftLib.scan(drive, Object.assign({ allDirs: true }, opts || {}));
  if (!r.ok) return r;
  const agg = aggregate(r.dirsFull || [], drive, r.summary && r.summary.totalBytes);
  return {
    ok: true, drive: drive, users: agg.users, systemBytes: agg.systemBytes,
    elapsedMs: r.elapsedMs, mftRecords: r.summary.mftRecords,
    // 缓存模式如实透传（hit/incremental/full + saved），调用方据此显示“是否用了缓存”。
    cache: r.cache || null,
    // P2-2：$MFT runlist 可能不完整时的告警同样透传，配额数字可能偏小。
    runlistTruncated: r.runlistTruncated === true ? true : undefined,
    warnings: Array.isArray(r.warnings) && r.warnings.length ? r.warnings : undefined
  };
}

module.exports = { analyze, aggregate, USER_SUBDIRS };
