#!/usr/bin/env node
// scripts/analyze-report.js — 报告分类缺口分析（R6 / L4）
//
// 只读一份磁盘扫描报告 JSON（不扫描磁盘、不联网、不改任何文件），回答两个问题：
//   1. 「其他」占了多少，离 < 10% 的目标还有多远；
//   2. 是哪些扩展名造成的，现行规则是否已覆盖、是否建议补规则、还是应保持未分类。
//
// 用法：
//   node scripts/analyze-report.js <report.json> [--json] [--out <file>]
//        [--top 20] [--max-other 10] [--check]
//   --check 在「其他」占比 >= 阈值时以退出码 2 结束（0 达标，1 输入/参数错误）。
//
// 为什么不自动改 lib/rules.js：分类是产品口径不是纯统计——把语义不明的扩展名硬塞进
// 某类只会让报告显得好看（真实占用并没有变得可解释）。脚本只给建议，规则表由人改、
// 由 test/rules-calibration.js 与 test/category-coverage.js 做回归。
'use strict';

const fs = require('fs');
const path = require('path');
const rules = require('../lib/rules.js');

const TARGET_PCT = 10; // L4 目标：「其他」占比 < 10%
const DEFAULT_TOP = 20;

// 这些扩展名本身不携带用途信息：常见于系统/模型/游戏/归档多种语境。
// 刻意保持「其他」（由目录语境补判），分析脚本对它们只解释不建议。
const AMBIGUOUS = new Set([
  'bin', 'dat', 'pgf', 'enc', 'dsv', 'ttf', 'otf', 'woff', 'woff2', 'wim', 'asar',
]);

// 尚未应用的候选规则：分析脚本据此给建议，但不影响分类行为。
// 确认后把对应项移入 lib/rules.js 的 EXT_CAT，并从这里删掉（test/rules-calibration 断言两者不重叠）。
const SUGGEST_RULES = {
  nim: '代码', jl: '代码', ml: '代码', el: '代码', lisp: '代码', nix: '代码',
  tf: '代码', hcl: '代码', awk: '代码', vim: '代码', zsh: '代码', s: '代码',
  mht: '文档', mhtml: '文档', cbr: '文档',
  rwl: '图片', sr2: '图片', srw: '图片', '3fr': '图片',
  mxf: '媒体', m3u: '媒体', m3u8: '媒体',
  lzma: '压缩包',
  msixupload: '安装包', appxupload: '安装包',
  crate: '依赖包',
};

const OTHER_LABELS = new Set(['其他', 'Other', 'Uncategorized', 'other', 'uncategorized']);

function normExt(ext) {
  return String(ext == null ? '' : ext).trim().toLowerCase().replace(/^\.+/, '');
}

function fmtBytes(n) {
  if (!isFinite(n) || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? String(v) : v.toFixed(2)) + ' ' + units[i];
}

function round2(n) {
  return Number((n || 0).toFixed(2));
}

// 对一个未分类扩展名做决策：
//   classified-in-current-rules —— 报告来自旧版规则，现行 EXT_CAT 已覆盖（重新扫描即可归类）
//   suggest                     —— 有候选规则（SUGGEST_RULES），建议补进 EXT_CAT
//   ambiguous                   —— 扩展名语义不唯一，保持「其他」并由目录语境判定
//   unknown                     —— 没有建议，保持「其他」，等更多真实样本确认
function classifyExt(rawExt) {
  const ext = normExt(rawExt);
  const inRules = rules.EXT_CAT[ext];
  if (inRules) {
    return {
      ext, decision: 'classified-in-current-rules', category: inRules,
      reason: '现行规则已覆盖（报告可能来自旧规则版本，重新扫描即可归类）',
    };
  }
  if (SUGGEST_RULES[ext]) {
    return {
      ext, decision: 'suggest', category: SUGGEST_RULES[ext],
      reason: '扩展名语义明确，建议补入 EXT_CAT',
    };
  }
  if (AMBIGUOUS.has(ext)) {
    return {
      ext, decision: 'ambiguous', category: null,
      reason: '扩展名语义不唯一（系统/模型/归档等语境都可能），保持「其他」由目录语境判定',
    };
  }
  return {
    ext, decision: 'unknown', category: null,
    reason: '暂无已知建议，保持「其他」并等待真实样本确认',
  };
}

function analyze(rep, opts) {
  if (!rep || typeof rep !== 'object' || Array.isArray(rep)) {
    throw new Error('报告必须是 JSON 对象');
  }
  const options = opts || {};
  const maxOtherPct = typeof options.maxOtherPct === 'number' && isFinite(options.maxOtherPct) && options.maxOtherPct >= 0
    ? options.maxOtherPct : TARGET_PCT;
  const topN = typeof options.top === 'number' && options.top > 0 ? Math.floor(options.top) : DEFAULT_TOP;
  const summary = (rep.summary && typeof rep.summary === 'object') ? rep.summary : {};
  const categories = Array.isArray(rep.category) ? rep.category : [];
  const notes = [];

  let totalBytes = Number(summary.totalBytes);
  if (!isFinite(totalBytes) || totalBytes <= 0) {
    totalBytes = categories.reduce(function (sum, c) {
      const b = Number(c && c.bytes);
      return sum + (isFinite(b) && b > 0 ? b : 0);
    }, 0);
  }
  if (!isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error('报告缺少有效的大小信息（summary.totalBytes 与 category 均为空或非正数）');
  }

  // 「其他」总量：优先取类别统计里标为「其他」的项；没有 category 字段时退回未分类清单合计。
  const hasCat = categories.length > 0;
  let otherBytes = 0;
  if (hasCat) {
    for (const c of categories) {
      if (c && OTHER_LABELS.has(String(c.label || '').trim())) {
        const b = Number(c.bytes);
        if (isFinite(b) && b > 0) otherBytes += b;
      }
    }
  } else {
    notes.push('报告缺少 category 字段：其他占比按 uncategorizedTop 合计估算（可能偏低）');
    const rawUncat = Array.isArray(rep.uncategorizedTop) ? rep.uncategorizedTop : [];
    otherBytes = rawUncat.reduce(function (sum, u) {
      const b = Number(u && u.bytes);
      return sum + (isFinite(b) && b > 0 ? b : 0);
    }, 0);
  }

  const rawUncat = Array.isArray(rep.uncategorizedTop) ? rep.uncategorizedTop : [];
  if (!Array.isArray(rep.uncategorizedTop)) {
    notes.push('报告不含 uncategorizedTop（旧版本报告）：无法给出扩展名级建议，只统计「其他」占比');
  }
  let listedBytesAll = 0;
  const uncatAll = [];
  for (const u of rawUncat) {
    if (!u || typeof u !== 'object') continue;
    const b = Number(u.bytes);
    if (!isFinite(b) || b <= 0) continue;
    const ext = normExt(u.ext);
    const count = Number(u.count);
    const meta = classifyExt(ext);
    listedBytesAll += b;
    uncatAll.push({
      ext,
      bytes: b,
      count: isFinite(count) && count > 0 ? count : 0,
      sharePct: round2((b / totalBytes) * 100),
      decision: meta.decision,
      category: meta.category,
      reason: meta.reason,
    });
  }
  uncatAll.sort(function (a, b) { return b.bytes - a.bytes; });
  const uncategorized = uncatAll.slice(0, topN);
  if (uncatAll.length > uncategorized.length) {
    notes.push('未分类扩展名共 ' + uncatAll.length + ' 个，仅列出前 ' + topN + ' 个（--top 可调整）');
  }

  const residualBytes = Math.max(0, otherBytes - listedBytesAll);
  if (residualBytes > 0) {
    notes.push('「其他」总量比未分类清单合计多 ' + fmtBytes(residualBytes) +
      '：报告只保存未分类 Top 20，尾部扩展名未列出（或旧报告中靠目录语境仍未归类）');
  }

  const sharePct = (otherBytes / totalBytes) * 100;
  const suggestions = uncatAll
    .filter(function (u) { return u.category && (u.decision === 'suggest' || u.decision === 'classified-in-current-rules'); })
    .map(function (u) {
      return {
        ext: u.ext, category: u.category, decision: u.decision, bytes: u.bytes,
      };
    });

  return {
    ok: true,
    file: options.file ? path.resolve(options.file) : null,
    generatedAt: rep.generatedAt || summary.scannedAt || null,
    tool: rep.tool && typeof rep.tool === 'object' ? rep.tool : null,
    roots: Array.isArray(summary.roots) ? summary.roots.slice() : [],
    totalBytes,
    thresholdPct: maxOtherPct,
    other: {
      bytes: otherBytes,
      sharePct: round2(sharePct),
      meetsTarget: round2(sharePct) < maxOtherPct,
    },
    listedOtherBytes: listedBytesAll,
    residualBytes,
    uncategorized,
    suggestions,
    notes,
  };
}

function formatText(res) {
  const L = [];
  L.push('报告：' + (res.file || '（内存数据）'));
  if (res.generatedAt) L.push('生成时间：' + res.generatedAt);
  if (res.tool && res.tool.version) L.push('工具版本：' + res.tool.version);
  if (res.roots.length) L.push('扫描范围：' + res.roots.join(', '));
  L.push('总大小：' + fmtBytes(res.totalBytes));
  L.push('「其他」：' + fmtBytes(res.other.bytes) + '（' + res.other.sharePct.toFixed(2) + '%）' +
    '，目标 < ' + res.thresholdPct + '% — ' + (res.other.meetsTarget ? '达标' : '未达标'));
  if (res.uncategorized.length) {
    L.push('');
    L.push('未分类扩展名（按占用排序）：');
    for (const u of res.uncategorized) {
      let tail;
      if (u.decision === 'classified-in-current-rules') tail = '现行规则已覆盖 → ' + u.category + '（重新扫描即可归类）';
      else if (u.decision === 'suggest') tail = '建议 → ' + u.category + '（尚未应用）';
      else if (u.decision === 'ambiguous') tail = '保持其他（语义不唯一）';
      else tail = '保持其他（暂无建议）';
      L.push('  .' + (u.ext || '(无扩展名)') + '  ' + fmtBytes(u.bytes) + '  ' + u.count + ' 个  ' +
        u.sharePct.toFixed(2) + '%  ' + tail);
    }
  } else {
    L.push('');
    L.push('未分类扩展名：无（报告未提供清单）');
  }
  if (res.residualBytes > 0) {
    L.push('');
    L.push('未列入清单的其他占用：' + fmtBytes(res.residualBytes));
  }
  if (res.suggestions.length) {
    L.push('');
    L.push('建议规则（按占用排序）：');
    for (const s of res.suggestions) {
      L.push('  ' + (s.decision === 'classified-in-current-rules' ? '已覆盖' : '建议') +
        ' .' + s.ext + ' → ' + s.category + '（' + fmtBytes(s.bytes) + '）');
    }
  }
  if (res.notes.length) {
    L.push('');
    L.push('说明：');
    for (const n of res.notes) L.push('  - ' + n);
  }
  return L.join('\n');
}

const USAGE = [
  '用法：node scripts/analyze-report.js <report.json> [options]',
  '  --json            以 JSON 输出分析结果',
  '  --out <file>      把 JSON 结果写入文件',
  '  --top <n>         列出前 n 个未分类扩展名（默认 ' + DEFAULT_TOP + '）',
  '  --max-other <pct> 「其他」占比目标阈值（默认 ' + TARGET_PCT + '）',
  '  --check           「其他」占比 >= 阈值时退出码 2（0 达标，1 错误）',
  '  --help            显示本帮助',
].join('\n');

function parseArgs(argv) {
  const opts = { json: false, check: false, out: null, top: DEFAULT_TOP, maxOther: TARGET_PCT, file: null, help: false };
  const args = Array.isArray(argv) ? argv.slice() : [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') { opts.help = true; continue; }
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--check') { opts.check = true; continue; }
    if (a === '--out') {
      if (!args[i + 1]) throw new Error('--out 需要文件路径');
      opts.out = args[++i];
      continue;
    }
    if (a === '--top') {
      const n = Number(args[++i]);
      if (!isFinite(n) || n <= 0 || Math.floor(n) !== n) throw new Error('--top 需要正整数');
      opts.top = n;
      continue;
    }
    if (a === '--max-other') {
      const n = Number(args[++i]);
      if (!isFinite(n) || n < 0) throw new Error('--max-other 需要非负数字');
      opts.maxOther = n;
      continue;
    }
    if (a.charAt(0) === '-' && a !== '-') throw new Error('未知参数：' + a);
    if (opts.file) throw new Error('只能指定一份报告文件');
    opts.file = a;
  }
  return opts;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error('FAIL: ' + e.message + '\n' + USAGE);
    return 1;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (!opts.file) {
    console.error('FAIL: 缺少报告文件\n' + USAGE);
    return 1;
  }
  let rep;
  try {
    const text = fs.readFileSync(opts.file, 'utf8');
    rep = JSON.parse(text);
  } catch (e) {
    console.error('FAIL: 无法读取/解析报告 JSON：' + e.message);
    return 1;
  }
  let res;
  try {
    res = analyze(rep, { file: opts.file, maxOtherPct: opts.maxOther, top: opts.top });
  } catch (e) {
    console.error('FAIL: ' + e.message);
    return 1;
  }
  if (opts.out) {
    try {
      fs.writeFileSync(opts.out, JSON.stringify(res, null, 2) + '\n', 'utf8');
    } catch (e) {
      console.error('FAIL: 写入 --out 失败：' + e.message);
      return 1;
    }
  }
  if (opts.json) console.log(JSON.stringify(res, null, 2));
  else console.log(formatText(res));
  if (opts.check) return res.other.meetsTarget ? 0 : 2;
  return 0;
}

module.exports = {
  analyze,
  classifyExt,
  formatText,
  parseArgs,
  main,
  SUGGEST_RULES,
  AMBIGUOUS,
  TARGET_PCT,
  DEFAULT_TOP,
};

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
