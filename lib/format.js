// lib/format.js — 共享格式化工具（Node 侧唯一实现，避免 fmtBytes 多处复制漂移）
'use strict';

// 与仓库长期口径一致：0/负数显示 '0 B'；≥100 取整，否则 1 位小数；单位 B/KB/MB/GB/TB。
function fmtBytes(n) {
  if (!n || n < 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n), k = 0;
  if (!Number.isFinite(v)) return '0 B';
  while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
  return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[k];
}

module.exports = { fmtBytes };
