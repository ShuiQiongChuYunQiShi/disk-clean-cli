// test/programs-usage.js — v0.14 程序使用证据（lib/programs.js + unused-programs 建议）
//
// 覆盖：
//   1) parsePrefetchName / parseInstallDate / parseRegistryJson / rot13 / parseUserAssistValue /
//      exeFromUserAssistName 的边界；
//   2) collectPrefetch 目录夹具（多 .pf 取最新、空目录/不存在 → unavailable）；
//   3) analyze：Prefetch 高/低置信度匹配、UserAssist 回退、无证据（prefetch-unavailable /
//      no-evidence）语义——「无数据 ≠ 未使用」；
//   4) suggestUnusedPrograms：只读建议形状、候选排序、cap 50、无候选/无证据返回 null；
//   5) 引擎 wiring（stub suggestUnusedPrograms）：scan 报告含该建议、Markdown 表格、execSummary=review；
//      抛错不影响扫描。
'use strict';
require('./_isolate.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const programsLib = require('../lib/programs.js');
const reportLib = require('../lib/report.js');
const engine = require('../lib/engine.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* ignore */ } }

(async function () {
  const DAY = programsLib.DAY_MS;

  // ---------------- 1) 纯函数边界 ----------------
  assert(programsLib.parsePrefetchName('CHROME.EXE-1A2B3C4D.pf') === 'chrome.exe', 'parsePrefetchName 基本');
  assert(programsLib.parsePrefetchName('notepad.exe-ABCDEF12.PF') === 'notepad.exe', 'parsePrefetchName 大小写');
  assert(programsLib.parsePrefetchName('foo-bar.exe-1234.pf') === 'foo-bar.exe', '名字含 - 时取最后一个 -');
  assert(programsLib.parsePrefetchName('x.pf') === null, '无 - → null');
  assert(programsLib.parsePrefetchName('noext') === null, '非 .pf → null');
  assert(programsLib.parsePrefetchName('') === null, '空 → null');
  assert(programsLib.parsePrefetchName('-abc.pf') === null, '- 在开头 → null');

  assert(programsLib.parseInstallDate('20240131') === '2024-01-31', 'InstallDate 正常');
  assert(programsLib.parseInstallDate('2024-01-31') === null, '带横线 → null');
  assert(programsLib.parseInstallDate('20241301') === null, '月非法 → null');
  assert(programsLib.parseInstallDate('') === null && programsLib.parseInstallDate(null) === null, '空 → null');

  const regText = JSON.stringify([
    { DisplayName: 'App A', DisplayVersion: '1.0', Publisher: 'Pub', InstallDate: '20240131', InstallLocation: 'C:\\AppA', EstimatedSize: 1024 },
    { DisplayName: '', EstimatedSize: 5 },
    { DisplayName: 'Sys Comp', SystemComponent: 1 },
    { DisplayName: 'Child', ParentKeyName: 'Parent' },
  ]);
  const reg = programsLib.parseRegistryJson(regText);
  assert(reg.length === 1 && reg[0].name === 'App A' && reg[0].sizeBytes === 1024 * 1024 &&
    reg[0].installDate === '2024-01-31' && reg[0].installLocation === 'C:\\AppA', 'parseRegistryJson 过滤与转换：' + JSON.stringify(reg));
  assert(programsLib.parseRegistryJson(JSON.stringify({ DisplayName: 'One', EstimatedSize: 2 })).length === 1, '单对象 JSON 也兼容');
  assert(programsLib.parseRegistryJson('not json').length === 0 && programsLib.parseRegistryJson('').length === 0, '坏/空 JSON → []');

  assert(programsLib.rot13('HRZR_EHACNGU') === 'UEME_RUNPATH', 'rot13 已知样例');
  assert(programsLib.rot13(programsLib.rot13('Abc-Xyz_123')) === 'Abc-Xyz_123', 'rot13 自反');

  // 72 字节 UserAssist 值：offset 4 运行计数 + offset 60 FILETIME 最后运行
  const t0 = Date.UTC(2026, 0, 1);
  const ft = BigInt(t0) * 10000n + 116444736000000000n;
  const uaBuf = Buffer.alloc(72);
  uaBuf.writeUInt32LE(7, 4);
  uaBuf.writeBigUInt64LE(ft, 60);
  const pv = programsLib.parseUserAssistValue(uaBuf.toString('base64'));
  assert(pv && pv.lastRunMs === t0 && pv.runCount === 7, 'parseUserAssistValue 偏移 60/4：' + JSON.stringify(pv));
  assert(programsLib.parseUserAssistValue(Buffer.alloc(10).toString('base64')) === null, '过短 → null');
  assert(programsLib.parseUserAssistValue('') === null, '空 → null');

  assert(programsLib.exeFromUserAssistName('UEME_RUNPATH:C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe') === 'chrome.exe', 'exe 名提取');
  assert(programsLib.exeFromUserAssistName('UEME_RUNPATH:C:\\Tools\\WeChat.EXE') === 'wechat.exe', 'exe 名提取（大写）');
  assert(programsLib.exeFromUserAssistName('Microsoft.Windows.Explorer') === null, 'UWP 名 → null');
  assert(programsLib.exeFromUserAssistName('UEME_CTLCUACount:ctor') === null, '非 exe → null');

  // ---------------- 2) collectPrefetch 目录夹具 ----------------
  {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-prog-pf-'));
    try {
      const now = Date.UTC(2026, 5, 1);
      const f1 = path.join(d, 'FOO.EXE-AAAAAAAA.pf');
      const f2 = path.join(d, 'FOO.EXE-BBBBBBBB.pf');
      const f3 = path.join(d, 'BAR.EXE-11111111.pf');
      fs.writeFileSync(f1, 'x'); fs.writeFileSync(f2, 'x'); fs.writeFileSync(f3, 'x');
      fs.utimesSync(f1, new Date(now - 10 * DAY), new Date(now - 10 * DAY));
      fs.utimesSync(f2, new Date(now - 2 * DAY), new Date(now - 2 * DAY));
      fs.utimesSync(f3, new Date(now - 30 * DAY), new Date(now - 30 * DAY));
      fs.writeFileSync(path.join(d, 'notes.txt'), 'x');
      const pf = programsLib.collectPrefetch(d);
      assert(pf.available === true, '非空目录 available');
      assert(pf.entries.get('foo.exe').lastRunMs === now - 2 * DAY, '同名多文件应取最新 mtime');
      assert(pf.entries.get('bar.exe').lastRunMs === now - 30 * DAY, 'bar 取自己的 mtime');
      assert(pf.entries.size === 2, '只收 .pf（notes.txt 忽略），实际 ' + pf.entries.size);
      const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-prog-pf-empty-'));
      assert(programsLib.collectPrefetch(empty).available === false && programsLib.collectPrefetch(empty).reason === 'empty', '空目录 → unavailable/empty');
      rmrf(empty);
      assert(programsLib.collectPrefetch(path.join(d, 'nope')).available === false, '不存在目录 → unavailable');
    } finally { rmrf(d); }
  }

  // ---------------- 3) analyze：Prefetch + UserAssist + 无证据 ----------------
  const NOW = Date.UTC(2026, 5, 1);
  const programs = [
    { name: 'Google Chrome', version: '1', publisher: 'Google', installDate: '2024-01-01', installLocation: 'C:\\FakeChrome', sizeBytes: 1000 },
    { name: 'NoMatch App', version: '2', installLocation: 'C:\\FakeNoMatch', sizeBytes: 2000 },
    { name: 'WeChat', sizeBytes: 500, installLocation: null },
    { name: 'Recent Tool', installLocation: 'C:\\FakeRecent', sizeBytes: 300 },
  ];
  const prefetch = { available: true, entries: new Map([
    ['chrome.exe', { lastRunMs: NOW - 10 * DAY }],
    ['wechat.exe', { lastRunMs: NOW - 200 * DAY }],
    ['recent.exe', { lastRunMs: NOW - 2 * DAY }],
  ]) };
  const exeLister = function (dir) {
    if (dir === 'C:\\FakeChrome') return ['chrome.exe'];
    if (dir === 'C:\\FakeRecent') return ['recent.exe'];
    return [];
  };
  const res = programsLib.analyze({ programs: programs, prefetch: prefetch, now: NOW, exeLister: exeLister });
  const by = (r, name) => r.programs.find(function (x) { return x.name === name; });
  const c = by(res, 'Google Chrome');
  assert(c.evidence === 'prefetch' && c.confidence === 'high' && c.lastRunDays === 10 && c.candidate === false, 'Chrome：prefetch 高置信度、10 天、非候选：' + JSON.stringify(c));
  const n = by(res, 'NoMatch App');
  assert(n.evidence === 'no-evidence' && n.lastRun === null && n.candidate === true, 'NoMatch：no-evidence 仍是候选（无数据 ≠ 未使用）');
  const w = by(res, 'WeChat');
  assert(w.evidence === 'prefetch' && w.confidence === 'low' && w.lastRunDays === 200 && w.candidate === true, 'WeChat：显示名回退低置信度、200 天、候选：' + JSON.stringify(w));
  const rt = by(res, 'Recent Tool');
  assert(rt.evidence === 'prefetch' && rt.lastRunDays === 2 && rt.candidate === false, 'Recent：非候选');

  // UserAssist 回退（Prefetch 不可用）
  const ua = new Map([['chrome.exe', { lastRunMs: NOW - 5 * DAY, runCount: 3 }]]);
  const resUa = programsLib.analyze({ programs: programs, prefetch: { available: false, reason: 'empty', entries: new Map() }, userAssist: ua, now: NOW, exeLister: exeLister });
  const cUa = by(resUa, 'Google Chrome');
  assert(cUa.evidence === 'userassist' && cUa.confidence === 'high' && cUa.lastRunDays === 5 && cUa.candidate === false, 'UA 回退：Chrome 有 UA 证据：' + JSON.stringify(cUa));
  assert(by(resUa, 'NoMatch App').evidence === 'no-evidence' && by(resUa, 'NoMatch App').candidate === true, 'UA 可用时未匹配仍为 no-evidence 候选');

  // 两个来源都没有 → 全 prefetch-unavailable，不出候选
  const resNone = programsLib.analyze({ programs: programs, prefetch: { available: false, entries: new Map() }, userAssist: new Map(), now: NOW, exeLister: exeLister });
  assert(resNone.programs.every(function (x) { return x.evidence === 'prefetch-unavailable' && x.candidate === false; }), '无任何证据源 → prefetch-unavailable 且无候选');

  // ---------------- 4) suggestUnusedPrograms ----------------
  const s = programsLib.suggestUnusedPrograms({ programs: programs, prefetch: prefetch, userAssist: new Map(), now: NOW, exeLister: exeLister });
  assert(s && s.type === 'unused-programs' && s.estBytes === null && s.risk === 'unknown', '建议形状（M5：risk=unknown，仅提示不代表低风险）：' + JSON.stringify(s && { t: s.type, e: s.estBytes, risk: s.risk }));
  assert(s.items.length === 2 && s.items[0].name === 'NoMatch App' && s.items[1].name === 'WeChat', '候选按大小降序：' + JSON.stringify(s.items.map(function (x) { return x.name; })));
  assert(s.note.indexOf('只读') >= 0 && s.note.indexOf('无数据 ≠ 未使用') >= 0 && s.note.indexOf('使用情况未知') >= 0, 'note 必须写清只读、使用情况未知与无数据语义');
  assert(s.items[1].evidence === 'prefetch' && s.items[0].evidence === 'no-evidence', 'items 带 evidence');

  const sRecent = programsLib.suggestUnusedPrograms({ programs: [programs[0], programs[3]], prefetch: prefetch, userAssist: new Map(), now: NOW, exeLister: exeLister });
  assert(sRecent === null, '全部近期用过 → null');
  const sNoEv = programsLib.suggestUnusedPrograms({ programs: programs, prefetch: { available: false, entries: new Map() }, userAssist: new Map(), now: NOW, exeLister: exeLister });
  assert(sNoEv === null, '无证据源 → null');

  // cap 50
  const many = [];
  for (let i = 0; i < 60; i++) many.push({ name: 'App ' + i, sizeBytes: 1000 + i });
  const sMany = programsLib.suggestUnusedPrograms({ programs: many, prefetch: { available: true, entries: new Map([['x.exe', { lastRunMs: NOW }]]) }, userAssist: new Map(), now: NOW, exeLister: function () { return []; } });
  assert(sMany.items.length === 50 && sMany.note.indexOf('仅列前 50') >= 0, '候选超过 50 应截断并注明，实际 ' + (sMany && sMany.items.length));

  // ---------------- 6) v0.21 落盘 TTL 缓存（collectSignals / readDiskSignals） ----------------
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-prog-cache-'));
    const cacheFile = path.join(tmpDir, 'signals.json');
    const T0 = Date.UTC(2026, 5, 1);
    const fakeSig = {
      at: T0,
      programs: [{ name: 'Cached App', version: '9.9', publisher: 'P', installDate: '2024-01-01', installLocation: 'C:\\CachedApp', sizeBytes: 4096 }],
      prefetch: { available: true, reason: null, entries: new Map([['cached.exe', { lastRunMs: T0 - 300 * DAY, firstRunMs: T0 - 600 * DAY }]]) },
      userAssist: new Map([['cached.exe', { lastRunMs: T0 - 250 * DAY, runCount: 2 }]]),
    };
    try {
      programsLib.resetSignalsCache();
      const w = programsLib.writeDiskSignals(cacheFile, fakeSig);
      assert(w === true && fs.existsSync(cacheFile), 'writeDiskSignals 应原子写入缓存文件');
      const doc = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      assert(doc.version === 1 && doc.at === T0 && Array.isArray(doc.programs), '缓存文件应带版本号与时间戳');
      const fresh = programsLib.readDiskSignals(cacheFile, T0 + 3600 * 1000, programsLib.SIGNALS_DISK_TTL_MS);
      assert(fresh && fresh.prefetch.entries instanceof Map && fresh.prefetch.entries.get('cached.exe').lastRunMs === T0 - 300 * DAY &&
        fresh.userAssist instanceof Map && fresh.userAssist.get('cached.exe').runCount === 2,
        'readDiskSignals 应还原 Map 结构（prefetch/userAssist）');
      assert(programsLib.readDiskSignals(cacheFile, T0 + programsLib.SIGNALS_DISK_TTL_MS + 1, programsLib.SIGNALS_DISK_TTL_MS) === null,
        '超过 24h TTL 应失效');
      assert(programsLib.readDiskSignals(cacheFile, T0 - 1000, programsLib.SIGNALS_DISK_TTL_MS) === null, '时间戳在未来应失效');
      fs.writeFileSync(cacheFile, '{bad json', 'utf8');
      assert(programsLib.readDiskSignals(cacheFile, T0 + 1000, programsLib.SIGNALS_DISK_TTL_MS) === null, '损坏缓存应安全返回 null');
      fs.writeFileSync(cacheFile, JSON.stringify({ version: 99, at: T0 }), 'utf8');
      assert(programsLib.readDiskSignals(cacheFile, T0 + 1000, programsLib.SIGNALS_DISK_TTL_MS) === null, '版本不符应无效');
      let calls = 0;
      const collectors = {
        registry: function () { calls++; return fakeSig.programs; },
        prefetch: function () { calls++; return fakeSig.prefetch; },
        userAssist: function () { calls++; return fakeSig.userAssist; },
      };
      programsLib.resetSignalsCache();
      const s1 = programsLib.collectSignals({ cacheFile: cacheFile, now: T0 + 5000, ttlMs: programsLib.SIGNALS_DISK_TTL_MS, collectors: collectors });
      assert(calls === 3 && s1.programs[0].name === 'Cached App', '首次无有效缓存应调用 collectors');
      programsLib.resetSignalsCache();
      let boom = 0;
      const noCollect = {
        registry: function () { boom++; return []; },
        prefetch: function () { boom++; return { available: false, entries: new Map() }; },
        userAssist: function () { boom++; return new Map(); },
      };
      const s2 = programsLib.collectSignals({ cacheFile: cacheFile, now: T0 + 6000, ttlMs: programsLib.SIGNALS_DISK_TTL_MS, collectors: noCollect });
      assert(boom === 0 && s2.programs[0].name === 'Cached App' && s2.prefetch.entries.get('cached.exe').lastRunMs === T0 - 300 * DAY,
        'TTL 内应命中磁盘缓存且不调用 collectors：boom=' + boom);
      const newSig = { at: T0 + 7000, programs: [{ name: 'Refreshed App', sizeBytes: 1 }], prefetch: { available: false, reason: 'empty', entries: new Map() }, userAssist: new Map() };
      const s3 = programsLib.collectSignals({
        cacheFile: cacheFile, now: T0 + 7000, refresh: true,
        collectors: { registry: function () { calls++; return newSig.programs; }, prefetch: function () { return newSig.prefetch; }, userAssist: function () { return newSig.userAssist; } },
      });
      assert(s3.programs[0].name === 'Refreshed App' && calls === 4, 'refresh:true 应跳过缓存重采');
      programsLib.resetSignalsCache();
      const s4 = programsLib.collectSignals({ cacheFile: cacheFile, now: T0 + 8000, ttlMs: programsLib.SIGNALS_DISK_TTL_MS, collectors: noCollect });
      assert(boom === 0 && s4.programs[0].name === 'Refreshed App', 'refresh 后磁盘缓存应已更新');
      programsLib.resetSignalsCache();
      const expiredNow = T0 + programsLib.SIGNALS_DISK_TTL_MS + 10000;
      const s5 = programsLib.collectSignals({ cacheFile: cacheFile, now: expiredNow, ttlMs: programsLib.SIGNALS_DISK_TTL_MS, collectors: collectors });
      assert(calls >= 6 && s5.programs[0].name === 'Cached App', '缓存过期应重新采集：calls=' + calls);
    } finally {
      programsLib.resetSignalsCache();
      rmrf(tmpDir);
    }
  }

  // 注：不再断言 actionForType('unused-programs')==='review'——未知类型默认回落 'review'，
  // 那会是一条恒真断言（删掉映射也照样绿）。真正的行为断言在下方 execSummary（estBytes null + review）。

  // ---------------- 5) 引擎 wiring（stub） ----------------
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-prog-tree-'));
  const repFile = path.join(os.tmpdir(), 'dsk-prog-rep-' + process.pid + '-' + Date.now() + '.json');
  const orig = programsLib.suggestUnusedPrograms;
  try {
    fs.writeFileSync(path.join(tree, 'a.txt'), 'x');
    programsLib.suggestUnusedPrograms = function () {
      return {
        type: 'unused-programs', title: '久未使用的程序（只读）', risk: 'unknown', estBytes: null,
        items: [{ name: 'Fake App', version: '1.0', publisher: 'P', installDate: '2024-01-01', sizeBytes: 1024, lastRun: '2025-01-01', lastRunDays: 400, evidence: 'prefetch', confidence: 'high' }],
        note: 'stub',
      };
    };
    const r = await engine.run(['--roots', tree, '--suggest', '--report', repFile]);
    assert(r && r.exitCode === 0, 'scan 应成功，实际 ' + JSON.stringify(r && r.exitCode));
    const rep = JSON.parse(fs.readFileSync(repFile, 'utf8'));
    const pu = (rep.suggestions || []).find(function (s2) { return s2.type === 'unused-programs'; });
    assert(pu && pu.items.length === 1 && pu.items[0].name === 'Fake App', 'scan 报告应纳入 unused-programs 建议');
    const md = fs.readFileSync(repFile.replace(/\.json$/i, '.md'), 'utf8');
    assert(md.indexOf('Fake App') >= 0, '默认语言 Markdown 应渲染程序表（程序名与语言无关）');
    // F1：保留默认语言选择验证——不强制中文，按 i18n.detect 选择断言对应段落
    const defaultLangP = require('../lib/i18n.js').detect('');
    if (defaultLangP === 'zh') assert(md.indexOf('智能建议') >= 0, '默认 zh 应输出中文建议标题');
    else assert(md.indexOf('Smart suggestions') >= 0, '默认 en 应输出英文建议标题');
    const es = reportLib.executiveSummary(rep).find(function (x) { return x.type === 'unused-programs'; });
    assert(es && es.action === 'review' && es.estBytes === null && es.risk === 'unknown', 'execSummary: review + null 估算 + risk=unknown（M5）');

    // v0.18：证据四值渲染（userassist 不得显示为「无记录」；prefetch-unavailable 与 no-evidence 区分）
    programsLib.suggestUnusedPrograms = function () {
      return {
        type: 'unused-programs', title: '久未使用的程序（只读）', risk: 'unknown', estBytes: null,
        items: [
          { name: 'UA App', version: '1', publisher: 'P', installDate: '2024-01-01', sizeBytes: 10, lastRun: '2025-01-01', lastRunDays: 400, evidence: 'userassist', confidence: 'high' },
          { name: 'Unk App', version: '1', publisher: 'P', installDate: '2024-01-01', sizeBytes: 10, lastRun: null, lastRunDays: null, evidence: 'prefetch-unavailable', confidence: null },
        ],
        note: 'stub',
      };
    };
    const r3 = await engine.run(['--roots', tree, '--suggest', '--report', repFile, '--lang', 'zh']);
    assert(r3 && r3.exitCode === 0, 'scan(userassist) 应成功');
    const md3 = fs.readFileSync(repFile.replace(/\.json$/i, '.md'), 'utf8');
    const uaRow = (md3.split(/\r?\n/).find(function (l) { return l.indexOf('UA App') >= 0; }) || '');
    assert(uaRow.indexOf('UserAssist') >= 0 && uaRow.indexOf('无记录') < 0, 'Markdown 对 userassist 应显示 UserAssist 而非无记录（v0.18）：' + uaRow);
    const unkRow = (md3.split(/\r?\n/).find(function (l) { return l.indexOf('Unk App') >= 0; }) || '');
    assert(unkRow.indexOf('无 Prefetch 数据') >= 0, 'zh Markdown 对 prefetch-unavailable 应标注无 Prefetch 数据（v0.18）：' + unkRow);

    // F1：显式英文环境复测（原英文环境失败点）
    const r3en = await engine.run(['--roots', tree, '--suggest', '--report', repFile, '--lang', 'en']);
    assert(r3en && r3en.exitCode === 0, 'scan(userassist, en) 应成功');
    const md3en = fs.readFileSync(repFile.replace(/\.json$/i, '.md'), 'utf8');
    const uaRowEn = (md3en.split(/\r?\n/).find(function (l) { return l.indexOf('UA App') >= 0; }) || '');
    const unkRowEn = (md3en.split(/\r?\n/).find(function (l) { return l.indexOf('Unk App') >= 0; }) || '');
    assert(uaRowEn.indexOf('UserAssist') >= 0 && uaRowEn.indexOf('无记录') < 0, 'en Markdown 对 userassist 应显示 UserAssist：' + uaRowEn);
    assert(unkRowEn.indexOf('no Prefetch data') >= 0 && unkRowEn.indexOf('无 Prefetch 数据') < 0, 'en Markdown 对 prefetch-unavailable 应标注 no Prefetch data：' + unkRowEn);

    programsLib.suggestUnusedPrograms = function () { throw new Error('boom'); };
    const r2 = await engine.run(['--roots', tree, '--suggest', '--report', repFile]);
    assert(r2 && r2.exitCode === 0, 'suggestUnusedPrograms 抛错不应影响扫描');
    const rep2 = JSON.parse(fs.readFileSync(repFile, 'utf8'));
    assert(!(rep2.suggestions || []).some(function (s2) { return s2.type === 'unused-programs'; }), '抛错时应无该建议');
  } finally {
    programsLib.suggestUnusedPrograms = orig;
    rmrf(tree);
    rmrf(repFile);
    rmrf(repFile.replace(/\.json$/i, '.md'));
  }

  console.log('PASS programs-usage.js');
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
