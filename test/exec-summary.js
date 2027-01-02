// test/exec-summary.js - 可执行摘要的单一派生（lib/report.js executiveSummary）
//
// 为什么需要：摘要同时被 CLI、Markdown、HTML 与 GUI 使用。若各面各自解释
// suggestions/risk/action，迟早出现“终端说清理、界面说人工确认”的漂移。
// 本套件锁住派生规则本身，渲染面只做展示。
'use strict';
require('./_isolate.js');

const reportLib = require('../lib/report.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

// 1. 逐条派生 + 动作映射
{
  const rep = {
    suggestions: [
      { type: 'junk-temp', title: '清理临时文件', risk: 'low', estBytes: 1000 },
      { type: 'recycle-bin', title: '清空回收站', risk: 'high-irreversible', estBytes: 500 },
      { type: 'organize-folders', title: '整理目录', risk: 'low', estBytes: 300 },
      { type: 'uninstall-orphans', title: '卸载残留', risk: 'high', estBytes: null },
      { type: 'duplicates', title: '重复文件', risk: 'medium' }, // 缺 estBytes
    ],
  };
  const sum = reportLib.executiveSummary(rep);
  assert(sum.length === 5, '每条建议都应有一行摘要，实际 ' + sum.length);
  assert(sum[0].action === 'clean' && sum[1].action === 'empty-recycle-bin' &&
    sum[2].action === 'organize' && sum[3].action === 'review',
    '动作映射应正确：' + JSON.stringify(sum.map((x) => x.action)));
  assert(sum[3].estBytes === null && sum[4].estBytes === null,
    'estBytes 缺失或为 null 时如实给 null（显示层写 —，不得编造 0）');
  assert(sum[0].estBytes === 1000, '数值 estBytes 原样保留');
  assert(sum[0].title === '清理临时文件' && sum[0].risk === 'low', '标题与风险应透传');
}

// 2. 空输入与未知类型
{
  assert(reportLib.executiveSummary({}).length === 0, '无 suggestions 时应为空数组');
  assert(reportLib.executiveSummary(null).length === 0, 'null 报告不得崩溃');
  assert(reportLib.actionForType('some-new-type') === 'review', '未知类型必须保守为人工确认');
  assert(reportLib.actionForType('recycle-bin') === 'empty-recycle-bin', '回收站是独立的不可逆动作');
  assert(reportLib.actionForType('old-files') === 'clean', 'v0.12 old-files 同样走清理动作映射');
}

// 3. 与建议顺序一致（摘要不得重排或丢项）
{
  const rep = { suggestions: [{ type: 'stale-large', title: 'A', estBytes: 5 }, { type: 'junk-temp', title: 'B', estBytes: 1 }] };
  const sum = reportLib.executiveSummary(rep);
  assert(sum.map((x) => x.title).join(',') === 'A,B', '摘要顺序必须与 suggestions 一致');
}

// 4. 可释放量分层（reclaimBuckets 单源，v0.39.0）
{
  const rep = {
    suggestions: [
      { type: 'junk-temp', title: '清理临时', risk: 'low', estBytes: 1000 },
      { type: 'recycle-bin', title: '清空回收站', risk: 'high-irreversible', estBytes: 500 },
      { type: 'organize-folders', title: '整理目录', risk: 'low', estBytes: 300 },
      { type: 'manual-cleanup', title: '手动处理', risk: 'unknown', estBytes: 2000 },
      { type: 'unused-programs', title: '久未使用', risk: 'unknown', estBytes: null },
    ],
  };
  const rb = reportLib.reclaimBuckets(rep);
  assert(rb.clean.length === 1 && rb.clean[0].type === 'junk-temp', 'clean 桶只收 action=clean 的建议');
  assert(rb.irreversible.length === 1 && rb.irreversible[0].type === 'recycle-bin', 'recycle-bin 进 irreversible 桶');
  assert(rb.organize.length === 1 && rb.organize[0].type === 'organize-folders', 'organize-folders 进 organize 桶');
  assert(rb.review.length === 2, 'manual-cleanup 与 unused-programs 进 review 桶');
  assert(rb.cleanTotal === 1000, 'cleanTotal 只算 clean 桶（1000），实际 ' + rb.cleanTotal);
  assert(rb.irreversibleTotal === 500 && rb.organizeTotal === 300 && rb.reviewTotal === 2000,
    '各桶合计应分别统计：' + JSON.stringify({ i: rb.irreversibleTotal, o: rb.organizeTotal, r: rb.reviewTotal }));
  assert(rb.clean.every((x) => x.action === 'clean'), '桶内项应保留 action 字段（单源派生）');
  const empty = reportLib.reclaimBuckets(null);
  assert(empty.cleanTotal === 0 && empty.review.length === 0 && empty.irreversible.length === 0,
    'null 报告应返回空桶而不是崩溃');
}

console.log('PASS exec-summary.js（4 组断言：逐条派生/动作映射/null 兜底/空输入/顺序一致/reclaimBuckets 分层）');
