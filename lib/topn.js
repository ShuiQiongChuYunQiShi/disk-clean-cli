// lib/topn.js — 按 bytes 的 TopN 最小堆（评审 P2-6）
//
// 旧实现在每次插入时对长度 100 的数组整体 sort：大目录/大 MFT（百万文件）下是
// O(n × 100 log 100)。最小堆只需 O(n log 100)，且保留同一组条目：
// 堆满后只有严格大于当前最小值（堆顶）才替换（与旧实现 `sz > tf[99]` 一致）。
// 输出前由调用方用 sortDesc() 降序排序一次（旧数组在每次插入后都是降序）。
'use strict';

function push(heap, item, limit) {
  if (!(limit > 0)) return;
  if (heap.length < limit) {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].bytes <= heap[i].bytes) break;
      const t = heap[p]; heap[p] = heap[i]; heap[i] = t;
      i = p;
    }
    return;
  }
  if (item.bytes <= heap[0].bytes) return;
  heap[0] = item;
  let i = 0;
  const n = heap.length;
  for (;;) {
    const l = i * 2 + 1, r = l + 1;
    let m = i;
    if (l < n && heap[l].bytes < heap[m].bytes) m = l;
    if (r < n && heap[r].bytes < heap[m].bytes) m = r;
    if (m === i) break;
    const t = heap[m]; heap[m] = heap[i]; heap[i] = t;
    i = m;
  }
}

// 原地降序排序并返回同一数组（调用方用它替换/返回结果）。
function sortDesc(heap) {
  return heap.sort(function (a, b) { return b.bytes - a.bytes; });
}

module.exports = { push: push, sortDesc: sortDesc };
