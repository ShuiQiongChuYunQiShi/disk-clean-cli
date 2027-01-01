// test/remediation-a.js — A 整改：保留文件保护（对象级 + 整子树 + 四入口）
'use strict';
require('./_isolate.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const engine = require('../lib/engine.js');
const clean = require('../lib/clean.js');
const guard = require('../lib/guard.js');
const rules = require('../lib/rules.js');
const safety = require('../lib/safety.js');
const audit = require('../lib/audit.js');
const ledger = require('../lib/mcp/ledger.js');
const toolsMod = require('../lib/mcp/tools.js');
const taskRunner = require('../lib/task-runner.js');
const workerTasks = require('../lib/worker-tasks.js');
const serve = require('../lib/serve.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }
function low(s) { return String(s || '').toLowerCase(); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { /* ignore */ } }
function daysAgoMs(d) { return Date.now() - d * 24 * 3600 * 1000; }
function fakeStatfs() { return { bsize: 4096, bavail: 1000, bfree: 1000 }; }
function writeConfig(dir) {
  const f = path.join(dir, 'cfg.json');
  fs.writeFileSync(f, JSON.stringify({
    thresholds: { staleMinDays: 1, staleMinBytes: 1, dupMinBytes: 1, oldMinDays: 1, oldMinBytes: 1 },
    scan: { mftPrepass: false },
  }));
  return f;
}
async function scanTree(root, reportFile, cfg) {
  const r = await engine.run(['--roots', root, '--suggest', '--no-mft', '--report', reportFile, '--config', cfg]);
  assert(r && r.exitCode === 0, 'scan should succeed: ' + JSON.stringify(r && r.error));
  return JSON.parse(fs.readFileSync(reportFile, 'utf8'));
}
async function jsonFetch(url, token, method, body) {
  const r = await fetch(url, {
    method: method || 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const txt = await r.text();
  let j = {}; try { j = JSON.parse(txt); } catch (e) { j = { raw: txt }; }
  return { status: r.status, body: j };
}

(async function () {
  const baseParent = path.dirname(os.tmpdir());
  const tmp = path.join(baseParent, 'dsk-rem-a-' + process.pid + '-' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const cfg = writeConfig(tmp);

    // ============ A1：3B a.bin + 7B b.tmp + 100B keep/hidden.bin，扫描排除 keep ============
    const userTree = path.join(tmp, 'a1tree');
    const tempRoot = path.join(userTree, 'Users', 'X', 'AppData', 'Local', 'Temp');
    const keepDir = path.join(tempRoot, 'keep');
    fs.mkdirSync(keepDir, { recursive: true });
    const aBin = path.join(tempRoot, 'a.bin');
    const bTmp = path.join(tempRoot, 'b.tmp');
    const hidden = path.join(keepDir, 'hidden.bin');
    fs.writeFileSync(aBin, Buffer.alloc(3, 1));
    fs.writeFileSync(bTmp, Buffer.alloc(7, 2));
    fs.writeFileSync(hidden, Buffer.alloc(100, 3));
    const repA1 = path.join(tmp, 'rep-a1.json');
    const rA1 = await engine.run(['--roots', userTree, '--exclude', keepDir, '--suggest', '--no-mft', '--report', repA1, '--config', cfg]);
    assert(rA1 && rA1.exitCode === 0, 'A1 scan exit 0');
    const rep1 = JSON.parse(fs.readFileSync(repA1, 'utf8'));
    assert(Array.isArray(rep1.summary.excludes) && rep1.summary.excludes.length === 1, 'A1 报告必须记录 summary.excludes');
    assert(rep1.summary.skipped.excluded === 1, 'A1 扫描跳过被排除目录');
    assert(rep1.summary.totalBytes === 10, 'A1 报告只统计 10B，实际 ' + rep1.summary.totalBytes);
    const jt1 = (rep1.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
    assert(jt1 && jt1.estBytes === 10, 'A1 junk-temp estBytes 应为 10，实际 ' + (jt1 && jt1.estBytes));
    const jtPaths1 = (jt1.paths || []).map(low).sort();
    assert(jtPaths1.length === 2 && jtPaths1.indexOf(low(aBin)) >= 0 && jtPaths1.indexOf(low(bTmp)) >= 0,
      'A1 候选应只有 a.bin 与 b.tmp：' + JSON.stringify(jt1.paths));
    assert(jtPaths1.indexOf(low(tempRoot)) < 0 && jtPaths1.indexOf(low(keepDir)) < 0 && jtPaths1.indexOf(low(hidden)) < 0,
      'A1 保留项与覆盖它的祖先都不应成为候选');
    const plan1 = clean.buildPlan('junk-temp', jt1.paths, rep1);
    assert(plan1.ok && plan1.paths.length === 2 && plan1.estBytes === 10, 'A1 计划应为 2 项 / 10B：' + JSON.stringify(plan1));
    let requested = null;
    const fakeRunner1 = function (script) {
      const mm = /ReadAllText\('([^']+)'/.exec(script);
      requested = JSON.parse(fs.readFileSync(mm[1].replace(/''/g, "'"), 'utf8'));
      return { ok: true, out: requested.map(function (_, i) { return 'ITEM ' + i + ' OK'; }).join('\n') + '\nOK ' + requested.length + '\n', err: '' };
    };
    const auditEntries = [];
    const ex1 = await clean.execute('junk-temp', plan1.paths, rep1, false, {
      plan: plan1, runPS: fakeRunner1, statfs: fakeStatfs, appendAudit: function (e) { auditEntries.push(e); return true; },
    });
    assert(ex1.ok && ex1.executed === 2 && ex1.total === 2, 'A1 执行应处理 2 项：' + JSON.stringify(ex1));
    const reqLow = requested.map(low);
    assert(reqLow.length === 2 && reqLow.indexOf(low(aBin)) >= 0 && reqLow.indexOf(low(bTmp)) >= 0,
      'A1 执行器实际只收到 a.bin/b.tmp：' + JSON.stringify(requested));
    assert(reqLow.indexOf(low(hidden)) < 0 && reqLow.indexOf(low(tempRoot)) < 0 && reqLow.indexOf(low(keepDir)) < 0,
      'A1 执行器不得收到保留项或覆盖它的祖先');
    assert(ex1.recycledConfirmedBytes === 10, 'A1 确认移走量 10B，实际 ' + ex1.recycledConfirmedBytes);
    assert(auditEntries.length === 1 && auditEntries[0].items.length === 2 && auditEntries[0].requested === 2, 'A1 逐项审计');
    assert(fs.existsSync(hidden), 'A1 保留文件仍在（替身未删）');

    // 显式传参：保留项、覆盖它的祖先都必须拒绝并说明原因
    const denyKeep = clean.buildPlan('junk-temp', [keepDir], rep1);
    assert(!denyKeep.ok && /排除\/保留范围/.test(denyKeep.error), 'A1 显式传保留目录应被拒绝：' + JSON.stringify(denyKeep));
    const denyAncestor = clean.buildPlan('junk-temp', [tempRoot], rep1);
    assert(!denyAncestor.ok && /无法证明整目录安全/.test(denyAncestor.error) && /保留范围/.test(denyAncestor.error),
      'A1 显式传包住保留项的祖先目录应拒绝并说明原因：' + JSON.stringify(denyAncestor));

    // 旧报告缺 summary.excludes：不得整目录处理
    const legacyRep = JSON.parse(JSON.stringify(rep1));
    delete legacyRep.summary.excludes;
    delete legacyRep.summary.safety;
    const legacyDir = path.join(userTree, 'Users', 'X', 'AppData', 'Local', 'Temp2');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'x.dat'), 'x');
    const planLegacy = clean.buildPlan('junk-temp', [tempRoot], legacyRep);
    assert(!planLegacy.ok && /旧报告缺少保留范围信息/.test(planLegacy.error), '旧报告整目录必须拒绝：' + JSON.stringify(planLegacy));
    Legacy:
    {
      const legacyEmpty = { summary: { roots: [low(userTree) + '\\'] }, suggestions: [], emptyDirSample: [legacyDir] };
      const p2 = clean.buildPlan('empty-dirs', [legacyDir], legacyEmpty);
      assert(!p2.ok && /旧报告缺少保留范围信息/.test(p2.error), '旧报告空目录整目录必须拒绝：' + JSON.stringify(p2));
    }

    // 异常空根报告
    const emptyRootRep = { summary: { excludes: [], roots: [] }, suggestions: [], emptyDirSample: [legacyDir] };
    const planNoRoots = clean.buildPlan('empty-dirs', [legacyDir], emptyRootRep);
    assert(!planNoRoots.ok && /roots 为空/.test(planNoRoots.error), 'roots 为空的报告必须拒绝');

    // ============ A2：模型 / 虚拟盘 / 缓存 / 云同步 / ProgramData 交叉检查 ============
    const t2 = path.join(tmp, 'a2tree');
    const appLocal = path.join(t2, 'Users', 'X', 'AppData', 'Local');
    const ollamaDir = path.join(t2, 'Users', 'X', '.ollama', 'models');
    const hfDir = path.join(t2, 'Users', 'X', '.cache', 'huggingface', 'hub');
    const lmDir = path.join(t2, 'Users', 'X', '.lmstudio', 'models');
    const vhdDir = path.join(appLocal, 'Docker', 'wsl', 'data');
    const dlDir = path.join(t2, 'Users', 'X', 'Downloads');
    fs.mkdirSync(ollamaDir, { recursive: true }); fs.mkdirSync(hfDir, { recursive: true });
    fs.mkdirSync(lmDir, { recursive: true }); fs.mkdirSync(vhdDir, { recursive: true });
    fs.mkdirSync(dlDir, { recursive: true });
    const ollamaFile = path.join(ollamaDir, 'm.bin');
    const hfFile = path.join(hfDir, 'h.bin');
    const lmFile = path.join(lmDir, 'l.bin');
    const vhdFile = path.join(vhdDir, 'ext4.vhdx');
    const safeOld = path.join(dlDir, 'oldbig.bin');
    const dupA = path.join(dlDir, 'dup1.bin'), dupB = path.join(dlDir, 'dup2.bin');
    fs.writeFileSync(ollamaFile, Buffer.alloc(500, 1));
    fs.writeFileSync(hfFile, Buffer.alloc(600, 2));
    fs.writeFileSync(lmFile, Buffer.alloc(700, 3));
    fs.writeFileSync(vhdFile, Buffer.alloc(800, 4));
    fs.writeFileSync(safeOld, Buffer.alloc(2000, 5));
    fs.writeFileSync(dupA, Buffer.alloc(30, 6)); fs.writeFileSync(dupB, Buffer.alloc(30, 6));
    const old = daysAgoMs(5);
    for (const p of [ollamaFile, hfFile, lmFile, vhdFile, safeOld, dupA, dupB]) fs.utimesSync(p, new Date(old), new Date(old));
    // 云同步（OneDrive - Team 变体）与 ProgramData 夹具
    const cloudDir = path.join(t2, 'Users', 'X', 'OneDrive - Team');
    fs.mkdirSync(cloudDir, { recursive: true });
    const cloudFile = path.join(cloudDir, 'cloud-old.bin');
    fs.writeFileSync(cloudFile, Buffer.alloc(1200, 8)); fs.utimesSync(cloudFile, new Date(old), new Date(old));
    const progData = path.join(t2, 'ProgramData', 'Vendor');
    fs.mkdirSync(progData, { recursive: true });
    const progFile = path.join(progData, 'pkg.bin');
    fs.writeFileSync(progFile, Buffer.alloc(900, 9)); fs.utimesSync(progFile, new Date(old), new Date(old));
    // 完整用户目录备份触发点（备份树下 AppData 链）
    const backupCache = path.join(t2, 'backup', 'Users', 'K', 'AppData', 'Local', 'D3DSCache');
    fs.mkdirSync(backupCache, { recursive: true });
    const backupFile = path.join(backupCache, 'b.bin');
    fs.writeFileSync(backupFile, Buffer.alloc(100, 10)); fs.utimesSync(backupFile, new Date(old), new Date(old));
    const repA2 = path.join(tmp, 'rep-a2.json');
    const rep2 = await scanTree(t2, repA2, cfg);
    const jt2 = (rep2.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
    const stale2 = (rep2.suggestions || []).find(function (s) { return s.type === 'stale-large'; });
    const old2 = (rep2.suggestions || []).find(function (s) { return s.type === 'old-files'; });
    const dup2 = (rep2.suggestions || []).find(function (s) { return s.type === 'duplicates'; });
    const manual2 = (rep2.suggestions || []).find(function (s) { return s.type === 'manual-cleanup'; });
    const roPaths = [ollamaFile, hfFile, lmFile, vhdFile];
    assert(manual2 && manual2.items.length >= 4, '只读清单应列出模型/虚拟盘');
    const allSuggestedPaths = [];
    if (jt2) for (const p of (jt2.paths || [])) allSuggestedPaths.push(p);
    if (stale2) for (const it of (stale2.items || [])) allSuggestedPaths.push(it.path);
    if (old2) for (const it of (old2.items || [])) allSuggestedPaths.push(it.path);
    if (dup2) for (const g of (dup2.groups || [])) { allSuggestedPaths.push(g.keep); for (const p of (g.removable || [])) allSuggestedPaths.push(p); }
    for (const p of roPaths.concat([cloudFile, progFile, backupFile])) {
      assert(allSuggestedPaths.every(function (x) { return low(x) !== low(p); }), '保留/只读/云/备份对象不得进入清理建议：' + p);
    }
    assert(stale2 && (stale2.items || []).some(function (it) { return low(it.path) === low(safeOld); }), '正常陈旧大文件仍应可建议');
    assert(dup2 && (dup2.groups || []).some(function (g) { return low(g.removable[0]) === low(dupA) || low(g.removable[0]) === low(dupB); }), '正常重复组仍应可建议');
    // 规则锚定：备份树下的用户链不命中垃圾规则
    const segsBackup = low('C:\\backup\\Users\\K\\AppData\\Local\\D3DSCache\\abc').replace(/^[a-z]:[\\/]/, '').split(/[\\/]+/).filter(Boolean);
    assert(rules.junkRootFor(segsBackup) === null, 'backup/Users/K/AppData/... 不应命中缓存规则');
    assert(rules.junkRootFor(segsBackup.slice(0, 1)) === null, '备份路径段不应命中');
    // 正常路径仍命中
    const normalSegs = low('C:\\Users\\K\\AppData\\Local\\D3DSCache\\abc').replace(/^[a-z]:[\\/]/, '').split(/[\\/]+/).filter(Boolean);
    assert(rules.junkRootFor(normalSegs) && rules.junkRootFor(normalSegs).label === 'DirectX 着色器缓存', '正常用户缓存路径仍应命中');
    // 显式传参拒绝只读 / 云 / ProgramData / 备份树
    const badRep = {
      summary: { excludes: [], roots: [low(t2) + '\\'] },
      suggestions: [
        { type: 'stale-large', items: roPaths.concat([cloudFile, progFile, backupFile]).map(function (p) { return { path: p, bytes: 1 }; }) },
        { type: 'old-files', items: roPaths.map(function (p) { return { path: p, bytes: 1 }; }) },
        { type: 'duplicates', groups: [{ size: 30, keep: dupA, removable: roPaths }] },
        { type: 'junk-temp', paths: roPaths.concat([cloudFile, backupFile]), pathItems: roPaths.map(function (p) { return { path: p, bytes: 1 }; }) },
      ],
      emptyDirSample: [],
    };
    for (const p of [ollamaFile, hfFile, lmFile, vhdFile]) {
      for (const type of ['stale-large', 'old-files', 'duplicates', 'junk-temp']) {
        const r = clean.buildPlan(type, [p], badRep);
        assert(!r.ok && /只读保留对象/.test(r.error), type + ' 显式传只读对象应拒绝：' + p + ' → ' + JSON.stringify(r));
      }
    }
    for (const type of ['stale-large', 'junk-temp']) {
      const rc = clean.buildPlan(type, [cloudFile], badRep);
      assert(!rc.ok && /云同步/.test(rc.error), type + ' 云同步变体 OneDrive - Team 应拒绝：' + JSON.stringify(rc));
      const rp = clean.buildPlan(type, [progFile], badRep);
      assert(!rp.ok && /受保护的系统路径/.test(rp.error), type + ' ProgramData 应拒绝：' + JSON.stringify(rp));
    }
    // 真实 ProgramData / Windows 路径（直接报告路径）
    const winRep = { summary: { excludes: [], roots: ['C:\\'] }, suggestions: [{ type: 'stale-large', items: [{ path: 'C:\\ProgramData\\x.bin', bytes: 2 }] }], emptyDirSample: [] };
    const rPd = clean.buildPlan('stale-large', ['C:\\ProgramData\\x.bin'], winRep);
    assert(!rPd.ok && /受保护的系统路径/.test(rPd.error), 'ProgramData 受保护拒绝');
    // 含只读项的祖先目录必须拒绝整目录（即便子文件未被直接点名）
    const mixedDir = path.join(tmp, 'mixed-ro');
    fs.mkdirSync(path.join(mixedDir, 'models'), { recursive: true });
    fs.writeFileSync(path.join(mixedDir, 'models', 'm.bin'), 'm');
    fs.writeFileSync(path.join(mixedDir, 'ok.bin'), 'ok');
    const roModelPath = path.join(mixedDir, 'models');
    const roHit = rules.readonlyInfoForPath(roModelPath, false);
    // mixed-ro 本身不是模型路径；改用 .ollama/models 作为父目录验证
    const parentRo = path.join(t2, 'Users', 'X', '.ollama');
    const repRoParent = {
      summary: { excludes: [], roots: [low(t2) + '\\'] },
      suggestions: [{ type: 'junk-temp', paths: [parentRo], pathItems: [{ path: parentRo, bytes: 500 }] }],
      emptyDirSample: [],
    };
    const rRoDir = clean.buildPlan('junk-temp', [parentRo], repRoParent);
    assert(!rRoDir.ok && (/只读保留对象/.test(rRoDir.error) || /无法证明整目录安全/.test(rRoDir.error)), '包含只读对象的祖先目录应拒绝：' + JSON.stringify(rRoDir));

    // ============ 联接越界（junction in subtree） ============
    const juncTree = path.join(tmp, 'jtree');
    const jTemp = path.join(juncTree, 'Users', 'X', 'AppData', 'Local', 'Temp');
    fs.mkdirSync(jTemp, { recursive: true });
    const jSafe = path.join(jTemp, 'safe.tmp');
    fs.writeFileSync(jSafe, Buffer.alloc(5, 1));
    const outside = path.join(tmp, 'outside-target');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.bin'), Buffer.alloc(50, 9));
    const junction = path.join(jTemp, 'link-out');
    let madeJunction = false;
    try { fs.symlinkSync(outside, junction, 'junction'); madeJunction = true; } catch (e) { madeJunction = false; }
    const rJ = await engine.run(['--roots', juncTree, '--suggest', '--no-mft', '--report', path.join(tmp, 'rep-j.json'), '--config', cfg]);
    const repJ = JSON.parse(fs.readFileSync(path.join(tmp, 'rep-j.json'), 'utf8'));
    const jtJ = (repJ.suggestions || []).find(function (s) { return s.type === 'junk-temp'; });
    if (madeJunction) {
      const jp = (jtJ && jtJ.paths || []).map(low);
      assert(jp.indexOf(low(jTemp)) < 0 && jp.indexOf(low(junction)) < 0, '含联接点的祖先目录不得整收，联接点本身不得成为候选：' + JSON.stringify(jtJ && jtJ.paths));
      assert(jp.indexOf(low(jSafe)) >= 0, '含联接点的目录展开后仍应收录安全叶子 safe.tmp');
      const jPlan = clean.buildPlan('junk-temp', [jTemp], repJ);
      assert(!jPlan.ok && /无法证明整目录安全/.test(jPlan.error) && /联接|符号链接/.test(jPlan.error),
        '显式传含联接点的目录必须拒绝整目录并说明原因：' + JSON.stringify(jPlan));
    } else {
      console.log('# 注意：当前环境无法创建 junction，联接越界目录子树用例已记录为未执行');
    }

    // ============ 年龄展开遵守相同否决（exclude/keep） ============
    const ageRep = {
      summary: { excludes: [low(keepDir) + '\\'], roots: [low(userTree) + '\\'] },
      suggestions: [{ type: 'junk-temp', estBytes: 110, items: [{ label: '用户临时目录', bytes: 110, count: 3 }], paths: [tempRoot], pathItems: [{ path: tempRoot, bytes: 110 }] }],
      emptyDirSample: [],
    };
    // cutoff 设在未来 → 所有宏文件都符合年龄，重点验证保留/排除否决
    const agePlan = clean.buildPlan('junk-temp', [tempRoot], ageRep, { olderThan: '1h', cutoffMs: Date.now() + 24 * 3600 * 1000 });
    assert(agePlan.ok, '年龄展开应成功：' + JSON.stringify(agePlan));
    const ap = agePlan.paths.map(low);
    assert(ap.indexOf(low(aBin)) >= 0 && ap.indexOf(low(bTmp)) >= 0, '年龄展开应包含允许的文件');
    assert(ap.indexOf(low(hidden)) < 0 && ap.indexOf(low(keepDir)) < 0 && ap.indexOf(low(tempRoot)) < 0,
      '年龄展开不得收录保留项或覆盖它的祖先：' + JSON.stringify(agePlan.paths));
    assert(agePlan.estBytes === 10, '年龄展开的允许项合计应为 10B，实际 ' + agePlan.estBytes);
    // 混合目录（内含保留项）：整目录不得收录，兄弟安全文件仍可收录
    const mixTemp = path.join(tmp, 'age-tree', 'Users', 'X', 'AppData', 'Local', 'Temp');
    const mixOldDir = path.join(mixTemp, 'oldDir');
    const mixKeep = path.join(mixOldDir, 'keep');
    fs.mkdirSync(mixKeep, { recursive: true });
    const mixDirOld = path.join(mixOldDir, 'inside.dat');
    const mixSibling = path.join(mixTemp, 'sibling.dat');
    fs.writeFileSync(mixDirOld, Buffer.alloc(20, 1));
    fs.writeFileSync(mixSibling, Buffer.alloc(9, 2));
    fs.writeFileSync(path.join(mixKeep, 'h.bin'), Buffer.alloc(40, 3));
    const mixRep = {
      summary: { excludes: [low(mixKeep) + '\\'], roots: [low(path.join(tmp, 'age-tree')) + '\\'] },
      suggestions: [{ type: 'junk-temp', estBytes: 1, items: [], paths: [mixTemp] }],
      emptyDirSample: [],
    };
    const mixPlan = clean.buildPlan('junk-temp', [mixTemp], mixRep, { olderThan: '1h', cutoffMs: Date.now() + 24 * 3600 * 1000 });
    assert(mixPlan.ok, '混合目录年龄展开应成功');
    const mp = mixPlan.paths.map(low);
    assert(mp.indexOf(low(mixOldDir)) < 0 && mp.indexOf(low(path.join(mixKeep, 'h.bin'))) < 0, '含保留项的目录不得整收');
    assert(mp.indexOf(low(mixSibling)) >= 0, '兄弟安全文件仍应可收录');

    // ============ 四入口实际处理请求检查 ============
    // 1) CLI（系统动作替身预加载，--yes 执行只拿到 a.bin/b.tmp，不触碰真实回收站）
    {
      const logFile = path.join(tmp, 'cli-fake.log');
      const scen = path.join(tmp, 'cli-scen.json');
      fs.writeFileSync(scen, JSON.stringify({
        removePaths: false,
        recycleLists: [[{ key: 'C:\\$Recycle.Bin\\S-1-5-21\\$Ia.bin', originalPath: aBin, size: 3 }, { key: 'C:\\$Recycle.Bin\\S-1-5-21\\$Ib.tmp', originalPath: bTmp, size: 7 }]],
      }));
      const preload = path.join(__dirname, '_fake-system-preload.js');
      const cli = path.join(__dirname, '..', 'bin', 'disk-clean.js');
      const env = Object.assign({}, process.env, {
        NODE_OPTIONS: (process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '') + '--require ' + preload.replace(/[\\]/g, '/'),
        DSK_FAKE_LOG: logFile, DSK_FAKE_SCENARIO: scen,
      });
      const rr = spawnSync(process.execPath, [cli, 'clean', 'junk-temp', '--yes', '--report', repA1], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
      assert(rr.status === 0, 'CLI A1 执行应退出 0，实际 ' + rr.status + ' ' + (rr.stderr || rr.stdout).slice(0, 300));
      const logs = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).map(function (l) { return JSON.parse(l); });
      const cp = logs.find(function (x) { return x.op === 'cleanPaths'; });
      assert(cp, 'CLI 应向执行器传递路径清单');
      const cl = cp.paths.map(low);
      assert(cl.length === 2 && cl.indexOf(low(aBin)) >= 0 && cl.indexOf(low(bTmp)) >= 0 && cl.indexOf(low(hidden)) < 0 && cl.indexOf(low(tempRoot)) < 0,
        'CLI 实际处理请求只能含 a.bin/b.tmp：' + JSON.stringify(cp.paths));
    }
    // 2) MCP（真实 tool handler + 捕获传给 worker 的请求）
    {
      const saved = audit.readJson(audit.reportFile());
      const origRun = taskRunner.runTask;
      try {
        audit.writeJson(audit.reportFile(), rep1);
        const calls = [];
        const session = { id: 'a-mcp', tokens: new Map() };
        ledger.add(session, [aBin, bTmp]);
        taskRunner.runTask = async function (name, taskArgs) {
          calls.push({ name: name, args: taskArgs });
          if (taskArgs.dryRun) return { ok: true, dryRun: true, paths: taskArgs.paths, estBytes: 10 };
          return { ok: true, executed: 2, total: 2, items: [], note: 'fake ok', planId: taskArgs.expectedPlanId };
        };
        const tool = toolsMod.tools().find(function (t) { return t.name === 'disk_clean'; });
        const pv = await tool.handler({ type: 'junk-temp' }, { session: session });
        assert(pv && pv.ok && pv.dryRun && pv.paths.length === 2, 'MCP 预览 A1：' + JSON.stringify(pv).slice(0, 200));
        const cf = await tool.handler({ type: 'junk-temp', confirm: true, confirmToken: pv.confirmToken }, { session: session });
        assert(cf && cf.ok, 'MCP 确认 A1 应成功：' + JSON.stringify(cf).slice(0, 200));
        const execCall = calls.find(function (x) { return !x.args.dryRun; });
        assert(execCall, 'MCP 应把确认请求交给 worker');
        const pl = (execCall.args.paths || []).map(low);
        assert(pl.length === 2 && pl.indexOf(low(aBin)) >= 0 && pl.indexOf(low(bTmp)) >= 0 && pl.indexOf(low(hidden)) < 0 && pl.indexOf(low(tempRoot)) < 0,
          'MCP 传给 worker 的实际路径只能含 a.bin/b.tmp：' + JSON.stringify(execCall.args.paths));
        assert(execCall.args.expectedPlanId, 'MCP 应把计划指纹传给 worker');
      } finally {
        taskRunner.runTask = origRun;
        audit.writeJson(audit.reportFile(), saved);
      }
    }
    // 3) HTTP（真实 serve 进程内，捕获 /api/clean 落给 worker 的请求）
    {
      const saved = audit.readJson(audit.reportFile());
      const origRun = taskRunner.runTask;
      let server = null;
      try {
        audit.writeJson(audit.reportFile(), rep1);
        const token = 'a-http-token';
        const calls = [];
        taskRunner.runTask = async function (name, taskArgs) {
          calls.push({ name: name, args: taskArgs });
          if (taskArgs.dryRun) return { ok: true, dryRun: true, paths: taskArgs.paths, estBytes: 10 };
          return { ok: true, executed: 2, total: 2, logicalRemovedBytes: 10, recycledConfirmedBytes: 10, space: { status: 'unknown' }, items: [], failedPaths: [], note: 'fake ok', planId: taskArgs.expectedPlanId };
        };
        server = serve.start({ port: 0, token: token, handleSignals: false });
        await new Promise(function (resolve, reject) { if (server.listening) return resolve(); server.once('listening', resolve); server.once('error', reject); });
        const baseUrl = 'http://127.0.0.1:' + server.address().port;
        const pv = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: [], dryRun: true });
        assert(pv.status === 200 && pv.body.ok && pv.body.paths.length === 2 && /^pv-/.test(pv.body.planId || ''),
          'HTTP 预览 A1 应签发一次性 planId：' + JSON.stringify(pv).slice(0, 200));
        // R1：跳过预览直接执行 / 伪造 planId 必须 400 拒绝
        const noPv = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: pv.body.paths, dryRun: false });
        assert(noPv.status === 400 && /planId/.test(noPv.body.error || ''), 'HTTP 缺 planId 执行必须拒绝：' + JSON.stringify(noPv).slice(0, 200));
        const badPv = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: pv.body.paths, dryRun: false, planId: 'pv-bogus' });
        assert(badPv.status === 400 && /无效的 planId/.test(badPv.body.error || ''), 'HTTP 伪造 planId 执行必须拒绝：' + JSON.stringify(badPv).slice(0, 200));
        const ex = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: pv.body.paths, dryRun: false, planId: pv.body.planId });
        assert(ex.status === 200 && ex.body.ok, 'HTTP 执行 A1：' + JSON.stringify(ex).slice(0, 200));
        // planId 一次性：同一 planId 再次执行必须拒绝
        const reuse = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: pv.body.paths, dryRun: false, planId: pv.body.planId });
        assert(reuse.status === 400 && /无效的 planId/.test(reuse.body.error || ''), 'HTTP planId 复用必须拒绝：' + JSON.stringify(reuse).slice(0, 200));
        const execCall = calls.find(function (x) { return !x.args.dryRun; });
        const hl = (execCall.args.paths || []).map(low);
        assert(hl.length === 2 && hl.indexOf(low(aBin)) >= 0 && hl.indexOf(low(bTmp)) >= 0 && hl.indexOf(low(hidden)) < 0 && hl.indexOf(low(tempRoot)) < 0,
          'HTTP 传给 worker 的实际路径只能含 a.bin/b.tmp：' + JSON.stringify(execCall.args.paths));
        // 空数组执行请求必须 400 拒绝，不能从报告重新选择
        const bad = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: [], dryRun: false });
        assert(bad.status === 400 && /planId/.test(bad.body.error || ''), 'HTTP 空数组无 planId 执行必须拒绝：' + JSON.stringify(bad));
        const pv2 = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: [], dryRun: true });
        const bad2 = await jsonFetch(baseUrl + '/api/clean', token, 'POST', { type: 'junk-temp', paths: [], dryRun: false, planId: pv2.body.planId });
        assert(bad2.status === 400 && /缺少 paths/.test(bad2.body.error || ''), 'HTTP 空数组带 planId 执行必须拒绝：' + JSON.stringify(bad2).slice(0, 200));
      } finally {
        taskRunner.runTask = origRun;
        audit.writeJson(audit.reportFile(), saved);
        if (server) await new Promise(function (r) { server.close(function () { r(); }); });
      }
    }
    // 4) worker（真实 worker 任务，注入系统动作替身并捕获实际执行路径）
    {
      const repFile = audit.reportFile();
      const saved = audit.readJson(repFile);
      const origExec = clean.execute;
      let captured = null;
      try {
        audit.writeJson(repFile, rep1);
        const inputPaths = clean.pathsFromReport('junk-temp', rep1);
        const pv = clean.buildPlan('junk-temp', inputPaths, rep1);
        assert(pv.ok, 'worker 用例前置计划应成功');
        clean.execute = function (type, paths, rep, dryRun, opts) {
          captured = paths.slice();
          const fakePS = function () { return { ok: true, out: paths.map(function (_, i) { return 'ITEM ' + i + ' OK'; }).join('\n') + '\nOK ' + paths.length + '\n', err: '' }; };
          return origExec(type, paths, rep, dryRun, Object.assign({}, opts, { runPS: fakePS, statfs: fakeStatfs, appendAudit: function () { return true; } }));
        };
        const task = workerTasks.getTask('clean');
        const r = await task.run({ type: 'junk-temp', paths: pv.paths, inputPaths: inputPaths, expectedPlanId: pv.planId, dryRun: false, reportPath: repFile }, { progress: function () {}, isCancelled: function () { return false; } });
        assert(r && r.ok, 'worker 执行 A1 应成功：' + JSON.stringify(r).slice(0, 200));
        const cl = (captured || []).map(low);
        assert(cl.length === 2 && cl.indexOf(low(aBin)) >= 0 && cl.indexOf(low(bTmp)) >= 0 && cl.indexOf(low(hidden)) < 0 && cl.indexOf(low(tempRoot)) < 0,
          'worker 实际执行路径只能含 a.bin/b.tmp：' + JSON.stringify(captured));
        // 计划指纹不一致 → worker 拒绝且不调用执行器
        captured = null;
        const bad = await task.run({ type: 'junk-temp', paths: pv.paths, inputPaths: inputPaths, expectedPlanId: 'deadbeef', dryRun: false, reportPath: repFile }, { progress: function () {}, isCancelled: function () { return false; } });
        assert(bad && bad.ok === false && /PLAN_STALE/.test(bad.code || '') && captured === null, 'worker 计划指纹不一致应拒绝且零执行：' + JSON.stringify(bad));
      } finally {
        clean.execute = origExec;
        audit.writeJson(repFile, saved);
      }
    }

    // ============ 自扫描进度文件不得进入 junk-temp 候选 ============
    {
      const progTree = path.join(tmp, 'progtree');
      const progTemp = path.join(progTree, 'Users', 'X', 'AppData', 'Local', 'Temp');
      const progKeep = path.join(progTemp, 'keep');
      fs.mkdirSync(progKeep, { recursive: true });
      fs.writeFileSync(path.join(progTemp, 'a.bin'), Buffer.alloc(3, 1));
      fs.writeFileSync(path.join(progTemp, 'b.tmp'), Buffer.alloc(7, 2));
      fs.writeFileSync(path.join(progKeep, 'hidden.bin'), Buffer.alloc(100, 3));
      const progFile = path.join(progTemp, 'dsk-progress-99999.json');
      fs.writeFileSync(progFile, '{"phase":"walk"}');
      const progRep = path.join(tmp, 'rep-prog.json');
      const rProg = await engine.run(['--roots', progTree, '--exclude', progKeep, '--suggest', '--no-mft', '--report', progRep, '--progress', progFile, '--config', cfg]);
      assert(rProg && rProg.exitCode === 0, '自进度文件用例 scan exit 0');
      const repProg = JSON.parse(fs.readFileSync(progRep, 'utf8'));
      const jp = (repProg.suggestions || []).find(x => x.type === 'junk-temp');
      const pList = ((jp && jp.paths) || []).map(low);
      assert(pList.indexOf(low(path.join(progTemp, 'a.bin'))) >= 0 && pList.indexOf(low(path.join(progTemp, 'b.tmp'))) >= 0,
        '正常文件应保留为 junk-temp 候选：' + JSON.stringify(pList));
      assert(pList.indexOf(low(progFile)) < 0, '扫描自身进度文件不得进入 junk-temp 候选：' + JSON.stringify(pList));
      assert(jp && jp.estBytes === 10, '跳过自身进度文件后 estBytes 应为 10，实际 ' + (jp && jp.estBytes));
    }

    // ============ 性能回归：多扫描根（quick 35 根）不得每文件重复 realpath 所有根 ============
    {
      const pRoots = [];
      const pFiles = [];
      for (let i = 0; i < 6; i++) {
        const rd = path.join(tmp, 'perf-roots', 'r' + i);
        fs.mkdirSync(rd, { recursive: true });
        pRoots.push(rd);
        for (let j = 0; j < 10; j++) {
          const f = path.join(rd, 'f' + j + '.tmp');
          fs.writeFileSync(f, 'x');
          pFiles.push(f);
        }
      }
      const pCtx = safety.makeContext({ roots: pRoots, excludes: [] });
      // 统计真实 realpath 调用次数（guard.canonKey 内部调用 fs.realpathSync.native）
      const origNative = fs.realpathSync.native;
      let realCalls = 0;
      try {
        fs.realpathSync.native = function (p) { realCalls++; return origNative(p); };
        for (const f of pFiles) {
          const d = safety.checkPath(f, pCtx, true);
          assert(!d.denied, '性能夹具路径应通过安全校验：' + f + ' -> ' + JSON.stringify(d));
        }
        const perFile = realCalls;
        // 旧实现：checkPath 每文件调用 guard.checkDestructivePath → roots.map(canonKey) + 自身 realpath
        // = 每文件 7 次（6 根 + 自身）；新实现：根在 makeContext 预计算，每文件仅自身 1 次
        assert(perFile <= pFiles.length * 2, 'checkPath 不得对每个文件重复 realpath 全部扫描根：realpath=' + perFile + ' files=' + pFiles.length + ' roots=' + pRoots.length);
        realCalls = 0;
        const info = safety.inspectDirectory(pRoots[0], pCtx);
        assert(info.safe && info.files === 10, 'inspectDirectory 性能夹具应完整通过：' + JSON.stringify(info));
        assert(realCalls <= 10 * 3 + 2, 'inspectDirectory 每文件也不得重复 realpath 全部扫描根：' + realCalls);
      } finally {
        fs.realpathSync.native = origNative;
      }
    }

    console.log('PASS remediation-a.js（保留文件保护：A1/A2/旧报告/只读/云/ProgramData/备份树/联接/年龄展开/四入口）');
  } finally {
    rmrf(tmp);
  }
})().catch(function (e) { console.error(e && e.stack ? e.stack : e); process.exit(1); });
