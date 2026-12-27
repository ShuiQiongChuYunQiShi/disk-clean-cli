// lib/age.js — 按年龄清理的单一实现（v0.12）
//
// 只做三件事：
//   · parseDuration：把 `24h / 7d / 2w / 1y` 解析成毫秒（正整数 + 单位，上限 50 年，非法返回 null）；
//   · isOldEnough：判断一个 stat 是否「足够旧」——mtime 与 birthtime 都有效时必须**都早于**
//     cutoff（任一较新都不算旧，借鉴 systemd-tmpfiles 的「任一时间戳较新就保留」）；
//   · bucketKey：把年龄分进报告用的 5 个分桶。
//
// 为什么不读 atime：Windows 的 LastAccessTime 默认关闭/延迟更新（NtfsDisableLastAccessUpdate），
// 很多机器上不可靠，不能当作删除依据。mtime/birthtime 才是可解释的证据。
'use strict';

const DAY_MS = 24 * 3600 * 1000;
const UNIT_MS = { h: 3600 * 1000, d: DAY_MS, w: 7 * DAY_MS, y: 365 * DAY_MS };
const MAX_MS = 50 * 365 * DAY_MS;

const BUCKETS = [
  { key: '<30d', maxMs: 30 * DAY_MS },
  { key: '30-90d', maxMs: 90 * DAY_MS },
  { key: '90-365d', maxMs: 365 * DAY_MS },
  { key: '365-730d', maxMs: 730 * DAY_MS },
  { key: '>730d', maxMs: Infinity },
];
const BUCKET_KEYS = BUCKETS.map(function (b) { return b.key; });

function parseDuration(input) {
  if (typeof input !== 'string') return null;
  const m = /^\s*(\d+)\s*([hdwy])\s*$/i.exec(input);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const ms = n * UNIT_MS[m[2].toLowerCase()];
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_MS) return null;
  return ms;
}

// st 可以来自 fs.statSync（mtimeMs/birthtimeMs）或任意同形对象。
// 没有有效的 mtimeMs → 判否（错删比漏删代价大）。
function isOldEnough(st, cutoffMs) {
  if (!st || !Number.isFinite(cutoffMs)) return false;
  const mt = Number(st.mtimeMs);
  if (!Number.isFinite(mt) || mt >= cutoffMs) return false;
  const bt = Number(st.birthtimeMs);
  if (Number.isFinite(bt) && bt >= cutoffMs) return false;
  return true;
}

function bucketKey(ageMs) {
  const a = Number(ageMs);
  if (!Number.isFinite(a) || a < 0) return '<30d';
  for (const b of BUCKETS) if (a < b.maxMs) return b.key;
  return '>730d';
}

module.exports = { DAY_MS, MAX_MS, BUCKETS, BUCKET_KEYS, parseDuration, isOldEnough, bucketKey };
