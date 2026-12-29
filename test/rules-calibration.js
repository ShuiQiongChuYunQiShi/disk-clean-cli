// test/rules-calibration.js — 分类规则校准与分析脚本（R6 / L4）
//
// 守三件事：
//   1. scripts/analyze-report.js 对报告 JSON 的只读分析正确：其他占比/目标判定/
//      未分类 Top/残余说明/建议规则/退出码，不扫描磁盘、不改文件；
//   2. R6 新增的扩展名规则确实生效（catOf 直接可判），且语义不唯一的扩展名仍留在「其他」；
//   3. 建议表（SUGGEST_RULES）与现行规则表（EXT_CAT）不重叠，避免"建议了已应用的规则"。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'analyze-report.js');
const rules = require('../lib/rules.js');
const analyzer = require('../scripts/analyze-report.js');

const MB = 1024 * 1024;

// ---------------------------------------------------------------- 1) R6 新增规则回归
{
  const NEW_RULES = {
    '代码': ['lua', 'dart', 'pl', 'r', 'asm', 'cmake', 'proto', 'graphql', 'gql', 'sol', 'zig',
      'vb', 'pas', 'hs', 'clj', 'ex', 'exs', 'erl', 'fs', 'fsx'],
    '文档': ['tex', 'rst', 'srt', 'vtt', 'ass', 'ssa', 'odt', 'ods', 'odp', 'xlsm', 'docm',
      'pptm', 'xlsb', 'mobi', 'azw3', 'fb2', 'djvu', 'xps', 'org', 'adoc'],
    '图片': ['heif', 'jxl', 'jfif', 'apng', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'orf', 'rw2',
      'raf', 'xcf', 'kra', 'tga', 'exr', 'hdr', 'psb', 'eps'],
    '媒体': ['mpg', 'mpeg', '3gp', '3g2', 'aif', 'aiff', 'alac', 'ape', 'midi', 'm2v', 'vob',
      'rm', 'rmvb', 'asf', 'amr', 'dts', 'ac3'],
    '压缩包': ['tgz', 'tbz2', 'txz', 'lz4', 'lz', 'lzh', 'arj', 'z', 'cpio', 'zipx'],
    '安装包': ['msixbundle', 'appxbundle', 'deb', 'rpm', 'pkg'],
    '系统': ['cpl', 'msc', 'scr', 'tlb', 'olb', 'ax', 'acm', 'efi'],
    '数据库': ['db3', 'dbf', 'mdbx', 'sqlitedb', 'myd', 'myi'],
    '虚拟磁盘': ['avhdx', 'hdd', 'qcow', 'vfd'],
    '依赖包': ['egg'],
    '开发产物': ['pyo', 'wasm', 'gcda', 'gcno', 'gcov', 'rlib', 'rmeta', 'tsbuildinfo'],
    '游戏资产': ['unity3d', 'unitypackage'],
    '移动安装包': ['xapk', 'apks', 'apkm'],
  };
  for (const cat of Object.keys(NEW_RULES)) {
    for (const ext of NEW_RULES[cat]) {
      assert(rules.EXT_CAT[ext] === cat, 'R6 规则 .' + ext + ' 应归「' + cat + '」，实际 ' + rules.EXT_CAT[ext]);
      assert(rules.catOf(ext, []) === cat, 'catOf(' + ext + ', []) 应为「' + cat + '」，实际 ' + rules.catOf(ext, []));
      assert(rules.catOf(ext.toUpperCase(), []) === cat, 'catOf 应大小写不敏感：' + ext);
    }
  }
  // 歧义扩展名保持「其他」，并仍可由目录语境补判（不能因补规则而抢走语境）
  const ambiguous = ['bin', 'dat', 'pgf', 'enc', 'dsv', 'ttf', 'otf', 'woff', 'woff2', 'wim', 'asar'];
  for (const ext of ambiguous) {
    assert(!rules.EXT_CAT[ext], '歧义扩展名 .' + ext + ' 不应写进 EXT_CAT');
    assert(rules.catOf(ext, []) === '其他', '.' + ext + ' 无目录语境时应保持「其他」，实际 ' + rules.catOf(ext, []));
  }
  assert(rules.catOf('dat', ['models', 'hf_cache']) === 'AI 模型', '歧义扩展名仍应由目录语境补判');
  // 系统/程序目录相关类型不得被新规则改成「可清理」类
  assert(rules.catOf('dll', ['windows', 'system32']) === '系统', '.dll 保持「系统」');
  assert(rules.catOf('cpl', ['windows', 'system32']) === '系统', '.cpl 归「系统」');
  assert(rules.catOf('efi', ['efi', 'microsoft', 'boot']) === '系统', '.efi 归「系统」');
  assert(rules.catOf('msc', ['windows', 'system32']) === '系统', '.msc 归「系统」');

  // 建议表不能建议已经应用的规则，也不能建议歧义扩展名
  for (const ext of Object.keys(analyzer.SUGGEST_RULES)) {
    assert(!rules.EXT_CAT[ext], 'SUGGEST_RULES 中的 .' + ext + ' 已在 EXT_CAT 中，应从建议表移除');
    assert(!analyzer.AMBIGUOUS.has(ext), 'SUGGEST_RULES 不应包含歧义扩展名 .' + ext);
    assert(Object.values(rules.EXT_CAT).indexOf(analyzer.SUGGEST_RULES[ext]) >= 0 ||
      analyzer.SUGGEST_RULES[ext] === '文档' || analyzer.SUGGEST_RULES[ext] === '图片' ||
      analyzer.SUGGEST_RULES[ext] === '媒体' || analyzer.SUGGEST_RULES[ext] === '压缩包' ||
      analyzer.SUGGEST_RULES[ext] === '安装包' || analyzer.SUGGEST_RULES[ext] === '依赖包',
    '建议类别应是规则表里已有的类别名：' + ext + ' → ' + analyzer.SUGGEST_RULES[ext]);
  }
  for (const ext of analyzer.AMBIGUOUS) {
    assert(!rules.EXT_CAT[ext], 'AMBIGUOUS 中的 .' + ext + ' 不应出现在 EXT_CAT');
  }
  console.log('  R6 规则：新增 ' + Object.keys(NEW_RULES).reduce(function (n, k) { return n + NEW_RULES[k].length; }, 0) +
    ' 项生效；' + ambiguous.length + ' 个歧义扩展名保持「其他」');
}

// ---------------------------------------------------------------- 2) analyze() 纯函数
const sampleBad = {
  generatedAt: '2026-12-26T00:00:00.000Z',
  tool: { name: 'disk-clean', version: '0.11.0' },
  summary: { excludes: [], roots: ['D:\\fake'], totalBytes: 100 * MB, totalFiles: 20, status: 'done' },
  category: [
    { label: '媒体', bytes: 60 * MB, count: 5 },
    { label: '其他', bytes: 25 * MB, count: 12 },
    { label: '文档', bytes: 15 * MB, count: 3 },
  ],
  uncategorizedTop: [
    { ext: 'bin', bytes: 10 * MB, count: 2, share: 10 },
    { ext: 'lua', bytes: 8 * MB, count: 5, share: 8 },
    { ext: 'nim', bytes: 3 * MB, count: 4, share: 3 },
    { ext: 'ttf', bytes: 2 * MB, count: 1, share: 2 },
    { ext: 'zzznew', bytes: 1 * MB, count: 1, share: 1 },
  ],
};
{
  const res = analyzer.analyze(sampleBad, { file: 'fake.json' });
  assert(res.ok === true && res.totalBytes === 100 * MB, '总大小应来自 summary.totalBytes');
  assert(res.other.bytes === 25 * MB && res.other.sharePct === 25, '其他应为 25MB / 25%：' + JSON.stringify(res.other));
  assert(res.other.meetsTarget === false && res.thresholdPct === 10, '25% 未达到 <10% 目标');
  assert(res.listedOtherBytes === 24 * MB && res.residualBytes === 1 * MB,
    '清单合计 24MB、残余 1MB，实际 ' + res.listedOtherBytes + '/' + res.residualBytes);
  assert(res.notes.some(function (n) { return n.indexOf('比未分类清单合计多') >= 0; }), '残余应有说明');
  const byExt = {};
  for (const u of res.uncategorized) byExt[u.ext] = u;
  assert(res.uncategorized.length === 5 && res.uncategorized[0].ext === 'bin', '应按占用排序并列出全部 5 项');
  assert(byExt.bin.decision === 'ambiguous' && byExt.bin.category === null, '.bin 应保持不确定，不建议规则');
  assert(byExt.ttf.decision === 'ambiguous' && byExt.ttf.category === null, '.ttf 应保持不确定，不建议规则');
  assert(byExt.lua.decision === 'classified-in-current-rules' && byExt.lua.category === '代码',
    '.lua 在旧报告里未分类，但现行规则已覆盖（应提示重新扫描）');
  assert(byExt.nim.decision === 'suggest' && byExt.nim.category === '代码', '.nim 应给出建议规则 → 代码');
  assert(byExt.zzznew.decision === 'unknown' && byExt.zzznew.category === null, '未知扩展名应保持其他');
  assert(res.suggestions.length === 2 && res.suggestions[0].ext === 'lua' && res.suggestions[1].ext === 'nim',
    '建议应按占用排序（lua 8MB 在 nim 3MB 前）：' + JSON.stringify(res.suggestions));
  assert(res.file === path.resolve('fake.json'), 'file 应解析为绝对路径');
  assert(res.roots.length === 1 && res.roots[0] === 'D:\\fake', 'roots 应透传');

  // 达标判定（严格 < 阈值），以及 --top 截断说明
  const resGood = analyzer.analyze({
    summary: { totalBytes: 100 * MB },
    category: [{ label: '其他', bytes: 5 * MB }],
    uncategorizedTop: [{ ext: 'zzznew', bytes: 2 * MB, count: 1 }],
  }, { maxOtherPct: 10 });
  assert(resGood.other.sharePct === 5 && resGood.other.meetsTarget === true, '5% 应达标');
  assert(resGood.residualBytes === 3 * MB, '达标报告残余仍应如实计算');
  const resEdge = analyzer.analyze({
    summary: { totalBytes: 100 * MB },
    category: [{ label: '其他', bytes: 10 * MB }],
    uncategorizedTop: [],
  }, { maxOtherPct: 10 });
  assert(resEdge.other.meetsTarget === false, '恰好 10% 不应算达标（目标是 <10%）');

  const resTop = analyzer.analyze(sampleBad, { top: 2 });
  assert(resTop.uncategorized.length === 2, '--top 2 应只列 2 条');
  assert(resTop.notes.some(function (n) { return n.indexOf('仅列出前 2 个') >= 0; }), '截断应有说明');

  // 缺少 uncategorizedTop（旧报告）与缺少 category 字段的降级
  const resLegacy = analyzer.analyze({
    summary: { totalBytes: 100 * MB },
    category: [{ label: '其他', bytes: 8 * MB }],
  });
  assert(resLegacy.uncategorized.length === 0 && resLegacy.residualBytes === 8 * MB, '旧报告无清单时残余为其他总量');
  assert(resLegacy.notes.some(function (n) { return n.indexOf('不含 uncategorizedTop') >= 0; }), '应说明缺少未分类清单');

  const resNoCat = analyzer.analyze({
    summary: { totalBytes: 100 * MB },
    uncategorizedTop: [{ ext: 'zzznew', bytes: 4 * MB, count: 2 }],
  });
  assert(resNoCat.other.bytes === 4 * MB && resNoCat.other.sharePct === 4, '无 category 时按未分类清单估算');
  assert(resNoCat.notes.some(function (n) { return n.indexOf('缺少 category') >= 0; }), '应说明估算口径');

  // 其他标签兼容英文 / 没有其他类别
  const resEn = analyzer.analyze({
    summary: { totalBytes: 50 * MB },
    category: [{ label: 'Other', bytes: 5 * MB }, { label: '媒体', bytes: 45 * MB }],
  });
  assert(resEn.other.bytes === 5 * MB && resEn.other.sharePct === 10, '英文 Other 标签应计入');
  const resNone = analyzer.analyze({
    summary: { totalBytes: 50 * MB },
    category: [{ label: '媒体', bytes: 50 * MB }],
  });
  assert(resNone.other.bytes === 0 && resNone.other.sharePct === 0 && resNone.other.meetsTarget === true,
    '没有其他类别时应为 0% 达标');

  // 非法输入
  for (const bad of [null, [], 'x', { summary: {}, category: [] }]) {
    let threw = false;
    try { analyzer.analyze(bad); } catch (e) { threw = true; }
    assert(threw, '非法报告应抛错：' + JSON.stringify(bad));
  }
  assert(analyzer.classifyExt('.NIM').category === '代码', 'classifyExt 应去点/小写并给出建议');
}

// ---------------------------------------------------------------- 3) CLI 行为
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-rules-cal-'));
try {
  const badFile = path.join(tmp, 'bad.json');
  const goodFile = path.join(tmp, 'good.json');
  const outFile = path.join(tmp, 'analysis.json');
  fs.writeFileSync(badFile, JSON.stringify(sampleBad));
  fs.writeFileSync(goodFile, JSON.stringify({
    summary: { totalBytes: 100 * MB },
    category: [{ label: '其他', bytes: 5 * MB }, { label: '媒体', bytes: 95 * MB }],
    uncategorizedTop: [{ ext: 'zzznew', bytes: 2 * MB, count: 1 }],
  }));
  const run = function (args) {
    const r = spawnSync(process.execPath, [SCRIPT].concat(args), {
      cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true,
    });
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  };

  const j = run([badFile, '--json', '--out', outFile]);
  assert(j.status === 0, '--json 应成功：' + j.stderr);
  const parsed = JSON.parse(j.stdout);
  assert(parsed.other.sharePct === 25 && parsed.uncategorized.length === 5, 'CLI JSON 结果应与纯函数一致');
  const saved = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert(saved.other.sharePct === 25 && saved.suggestions.length === 2, '--out 文件应与 stdout 一致');

  const t = run([badFile]);
  assert(t.status === 0 && t.stdout.indexOf('「其他」：25.00 MB（25.00%）') >= 0 && t.stdout.indexOf('未达标') >= 0,
    '文本输出应显示其他占比与未达标：' + t.stdout.slice(0, 200));
  assert(t.stdout.indexOf('.lua') >= 0 && t.stdout.indexOf('.nim') >= 0 && t.stdout.indexOf('建议规则') >= 0,
    '文本输出应列出未分类扩展名与建议规则');
  assert(t.stdout.indexOf('未列入清单的其他占用') >= 0, '文本输出应说明残余占用');

  const cRed = run([badFile, '--check']);
  assert(cRed.status === 2, '--check 在 25% 其他时应退出 2，实际 ' + cRed.status);
  const cGreen = run([goodFile, '--check']);
  assert(cGreen.status === 0, '--check 在 5% 其他时应退出 0，实际 ' + cGreen.status);
  const cLoose = run([badFile, '--check', '--max-other', '30']);
  assert(cLoose.status === 0, '--max-other 30 时 25% 应达标，实际 ' + cLoose.status);
  const top2 = run([badFile, '--json', '--top', '2']);
  assert(JSON.parse(top2.stdout).uncategorized.length === 2, '--top 2 应生效');

  assert(run([]).status === 1, '缺少报告文件应退出 1');
  assert(run([path.join(tmp, 'nope.json')]).status === 1, '文件不存在应退出 1');
  const broken = path.join(tmp, 'broken.json');
  fs.writeFileSync(broken, '{not json');
  const cBroken = run([broken]);
  assert(cBroken.status === 1 && cBroken.stderr.indexOf('FAIL') >= 0, '非法 JSON 应退出 1 并报错');
  assert(run([badFile, '--top', '0']).status === 1, '--top 0 应报参数错误');
  assert(run([badFile, '--max-other', '-1']).status === 1, '--max-other 负数应报参数错误');
  assert(run([badFile, '--bogus']).status === 1, '未知参数应报错');
  const h = run(['--help']);
  assert(h.status === 0 && h.stdout.indexOf('用法') >= 0, '--help 应显示用法');

  console.log('PASS rules-calibration.js（R6 规则回归、分析脚本纯函数与 CLI 退出码/输出均通过）');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- 4) 真实报告形状（端到端）
// 合成报告测的是脚本自身逻辑；这里用引擎真实扫描产出报告再喂给分析脚本，
// 防止字段改名/结构漂移导致"脚本只对自造 JSON 有效"。
{
  const tree = path.join(ROOT, 'test', 'tree', 'r6-cal');
  try {
    fs.rmSync(tree, { recursive: true, force: true, maxRetries: 3 });
    const scanRoot = path.join(tree, 'scanme');
    fs.mkdirSync(scanRoot, { recursive: true });
    fs.writeFileSync(path.join(scanRoot, 'a.lua'), Buffer.alloc(40 * 1024, 0x41));
    fs.writeFileSync(path.join(scanRoot, 'b.unknownext99'), Buffer.alloc(60 * 1024, 0x42));
    const reportPath = path.join(tree, 'r.json');
    execFileSync(process.execPath,
      [path.join(ROOT, 'bin', 'disk-clean.js'), 'scan', scanRoot, '--report', reportPath, '--lang', 'zh'],
      { encoding: 'utf8', windowsHide: true, timeout: 180000 });
    const rep = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const res = analyzer.analyze(rep, { file: reportPath });
    assert(res.totalBytes >= 100 * 1024, '真实报告总大小应至少包含两个合成文件：' + res.totalBytes);
    assert(res.other.bytes >= 60 * 1024 && res.other.sharePct > 0, '真实报告「其他」应包含未分类文件');
    assert(res.uncategorized.some(function (u) { return u.ext === 'unknownext99' && u.decision === 'unknown'; }),
      '真实报告的未分类 Top 应含 unknownext99 且判为暂无建议：' + JSON.stringify(res.uncategorized));
    assert(!res.uncategorized.some(function (u) { return u.ext === 'lua'; }),
      'R6 已给 .lua 加规则，真实报告不应再把它列入未分类');
    assert(res.residualBytes === Math.max(0, res.other.bytes - res.listedOtherBytes),
      '残余占用计算应与真实报告一致');
  } finally {
    try { fs.rmSync(tree, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }
}
